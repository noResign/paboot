package com.noresign.paboot.network.http

import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.test.runTest
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import retrofit2.HttpException
import retrofit2.Response

class NetworkResultTest {

    @Test
    fun `safeApiCall rethrows CancellationException`() = runTest {
        try {
            safeApiCall<String> { throw CancellationException("cancelled") }
            fail("expected CancellationException to propagate")
        } catch (e: CancellationException) {
            assertEquals("cancelled", e.message)
        }
    }

    @Test
    fun `safeApiCall maps HttpException body and code`() = runTest {
        val body = """{"error":"already exists","code":"workspace_exists"}"""
            .toResponseBody("application/json".toMediaType())
        val response = Response.error<String>(409, body)

        val result = safeApiCall<String> { throw HttpException(response) }

        assertTrue(result is NetworkResult.Error)
        val err = result as NetworkResult.Error
        assertEquals(409, err.code)
        assertEquals("already exists", err.message)
        assertEquals("workspace_exists", err.apiCode)
    }

    @Test
    fun `safeApiCall maps IOException to -1`() = runTest {
        val result = safeApiCall<String> { throw IOException("timeout") }

        assertTrue(result is NetworkResult.Error)
        val err = result as NetworkResult.Error
        assertEquals(-1, err.code)
        assertEquals("timeout", err.message)
    }

    @Test
    fun `safeApiCall maps unexpected Exception to -2`() = runTest {
        val result = safeApiCall<String> { throw IllegalStateException("boom") }

        assertTrue(result is NetworkResult.Error)
        val err = result as NetworkResult.Error
        assertEquals(-2, err.code)
        assertEquals("boom", err.message)
    }
}
