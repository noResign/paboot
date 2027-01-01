package com.noresign.paboot.data.repository

import com.noresign.paboot.network.daemon.PabootApi
import com.noresign.paboot.network.http.NetworkResult
import java.io.IOException
import java.lang.reflect.Proxy
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class DaemonApiProviderTest {

    private val dummyApi: PabootApi = Proxy.newProxyInstance(
        PabootApi::class.java.classLoader,
        arrayOf(PabootApi::class.java),
    ) { _, _, _ -> error("unexpected method call on dummyApi") } as PabootApi

    private val unconfigured = object : DaemonApiProvider {
        override fun credentials(): DaemonApiProvider.DaemonCredentials? = null
        override fun api(): PabootApi? = null
    }

    private val configured = object : DaemonApiProvider {
        override fun credentials() = DaemonApiProvider.DaemonCredentials("http://127.0.0.1:4780", "tok")
        override fun api(): PabootApi = dummyApi
    }

    @Test
    fun `callApi returns not-configured error when api is null`() = runBlocking {
        val result = unconfigured.callApi { "never" }
        assertTrue(result is NetworkResult.Error)
        val err = result as NetworkResult.Error
        assertEquals(-2, err.code)
        assertEquals(ERROR_NOT_CONFIGURED, err.message)
    }

    @Test
    fun `callApiMap transforms success and preserves error`() = runBlocking {
        val ok = configured.callApiMap({ 21 }) { it * 2 }
        assertEquals(NetworkResult.Success(42), ok)

        val fail = configured.callApiMap<Int, Int>({ throw IOException("offline") }) { it * 2 }
        assertTrue(fail is NetworkResult.Error)
        val err = fail as NetworkResult.Error
        assertEquals(-1, err.code)
        assertEquals("offline", err.message)
    }

    @Test
    fun `callApiUnit collapses response to Unit`() = runBlocking {
        val result = configured.callApiUnit { "ignored" }
        assertEquals(NetworkResult.Success(Unit), result)
    }
}
