package com.noresign.paboot.model.session

import com.noresign.paboot.network.daemon.dto.SessionDto
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 会话列表分组：根目录全部平铺按活跃时间倒序（不再按 3 天切「更早」，由 UI 按 7 条分页展开）
 * + 子目录按 cwd 分组（docs/ui/mobile/pages/sessions.md §6.2）。
 */
class SessionGroupingTest {

    private val now = 1_700_000_000_000L
    private val day = 24L * 60 * 60 * 1000
    private val root = "/w"

    private fun session(id: String, agoMs: Long, cwd: String = root) =
        SessionDto(id = id, cwd = cwd, lastActiveAt = now - agoMs)

    @Test
    fun `root sessions stay together sorted by lastActiveAt descending regardless of age`() {
        val model = groupByCwd(
            listOf(
                session("old-a", agoMs = 10 * day),
                session("new-a", agoMs = day),
                session("old-b", agoMs = 4 * day),
                session("new-b", agoMs = 2 * day),
            ),
            workspacePath = root,
        )

        assertEquals(7, SESSION_PAGE_SIZE)
        assertEquals(3, SESSION_LOAD_MORE_STEP)
        assertEquals(listOf("new-a", "new-b", "old-b", "old-a"), model.rootSessions.map { it.id })
    }

    @Test
    fun `subdirectory sessions are grouped separately from root sessions`() {
        val model = groupByCwd(
            listOf(
                session("root-old", agoMs = 30 * day),
                session("sub-old", agoMs = 30 * day, cwd = "$root/pkg"),
                session("sub-new", agoMs = day, cwd = "$root/pkg"),
            ),
            workspacePath = root,
        )

        assertEquals(listOf("root-old"), model.rootSessions.map { it.id })
        assertEquals(1, model.subGroups.size)
        assertEquals("pkg", model.subGroups.single().displayName)
        assertEquals(listOf("sub-new", "sub-old"), model.subGroups.single().sessions.map { it.id })
    }

    @Test
    fun `without a workspace everything is grouped by cwd`() {
        val model = groupByCwd(listOf(session("a", agoMs = 30 * day)), workspacePath = null)

        assertTrue(model.rootSessions.isEmpty())
        assertEquals(listOf("a"), model.subGroups.single().sessions.map { it.id })
    }

    @Test
    fun `delegated child sessions move into their own collapsible section`() {
        val child = SessionDto(id = "child-1", cwd = root, lastActiveAt = now - day, parentSessionId = "parent-1")
        val model = groupByCwd(
            listOf(session("root-1", agoMs = day), child),
            workspacePath = root,
        )

        assertEquals(listOf("root-1"), model.rootSessions.map { it.id })
        assertEquals(listOf("child-1"), model.delegatedSessions.map { it.id })
        assertEquals(setOf("root-1", "child-1"), model.allSessions.map { it.id }.toSet())
    }

    @Test
    fun `waiting delegated child sessions surface into root sessions instead of staying collapsed`() {
        val waitingChild = SessionDto(
            id = "child-wait",
            cwd = root,
            lastActiveAt = now - 10 * day,
            parentSessionId = "parent-1",
            waitingPermissionCount = 2,
        )
        val idleChild = SessionDto(
            id = "child-idle",
            cwd = root,
            lastActiveAt = now - day,
            parentSessionId = "parent-1",
            waitingPermissionCount = 0,
        )
        val model = groupByCwd(
            listOf(session("root-1", agoMs = day), waitingChild, idleChild),
            workspacePath = root,
        )

        assertEquals(listOf("root-1", "child-wait"), model.rootSessions.map { it.id })
        assertEquals(listOf("child-idle"), model.delegatedSessions.map { it.id })
    }

    @Test
    fun `filterVisibleGroupSessions keeps at least 7 items and drops inactive items older than 30 days beyond first page`() {
        val list = buildList {
            repeat(7) { i -> add(session("p1-$i", agoMs = (35 + i) * day)) }
            add(session("within-30d", agoMs = 10 * day))
            add(session("stale-idle", agoMs = 45 * day))
            add(SessionDto(id = "stale-running", cwd = root, lastActiveAt = now - 50 * day, running = true))
            add(SessionDto(id = "stale-waiting", cwd = root, lastActiveAt = now - 60 * day, waitingPermissionCount = 1))
        }
        val visible = filterVisibleGroupSessions(list, now = now)
        assertEquals(
            listOf("p1-0", "p1-1", "p1-2", "p1-3", "p1-4", "p1-5", "p1-6", "within-30d", "stale-running", "stale-waiting"),
            visible.map { it.id },
        )
    }
}
