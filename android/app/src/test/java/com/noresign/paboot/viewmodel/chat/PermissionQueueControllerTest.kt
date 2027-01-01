package com.noresign.paboot.viewmodel.chat

import com.noresign.paboot.data.repository.ChatRepository
import com.noresign.paboot.data.repository.DaemonApiProvider
import com.noresign.paboot.network.daemon.PabootStream
import com.noresign.paboot.network.daemon.dto.NormalizedEvent
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PermissionQueueControllerTest {

    private fun controller(): PermissionQueueController {
        val noOpProvider = object : DaemonApiProvider {
            override fun credentials(): DaemonApiProvider.DaemonCredentials? = null
            override fun api() = null
        }
        return PermissionQueueController(
            scope = CoroutineScope(SupervisorJob()),
            repository = ChatRepository(apiProvider = noOpProvider, stream = PabootStream.default),
            onError = {},
        )
    }

    private fun req(id: String, status: String? = "pending") = NormalizedEvent.PermissionRequest(
        permissionId = id,
        toolName = "Bash",
        status = status,
    )

    @Test
    fun `enqueue queues concurrent requests in FIFO order and deduplicates`() {
        val c = controller()
        c.enqueue(req("p1"))
        c.enqueue(req("p2"))
        c.enqueue(req("p1")) // duplicate
        c.enqueue(req("p3"))

        assertEquals("p1", c.state.value.current?.permissionId)
        c.dismiss("p1")
        assertEquals("p2", c.state.value.current?.permissionId)
        c.dismiss("p2")
        assertEquals("p3", c.state.value.current?.permissionId)
        c.dismiss("p3")
        assertNull(c.state.value.current)
    }

    @Test
    fun `non-pending status frame dismisses active or queued request`() {
        val c = controller()
        c.enqueue(req("p1"))
        c.enqueue(req("p2"))
        c.enqueue(req("p3"))

        // Dismiss queued middle item via resolved status frame
        c.enqueue(req("p2", status = "timed_out"))
        assertEquals("p1", c.state.value.current?.permissionId)

        // Dismiss active item via resolved status frame -> jumps straight to p3
        c.enqueue(req("p1", status = "allowed"))
        assertEquals("p3", c.state.value.current?.permissionId)
    }

    @Test
    fun `clear empties active request and queue`() {
        val c = controller()
        c.enqueue(req("p1"))
        c.enqueue(req("p2"))
        c.clear()

        assertNull(c.state.value.current)
        // Re-enqueueing previously cleared id works cleanly
        c.enqueue(req("p1"))
        assertEquals("p1", c.state.value.current?.permissionId)
    }
}
