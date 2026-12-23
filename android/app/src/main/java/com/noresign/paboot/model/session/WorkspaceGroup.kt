package com.noresign.paboot.model.session

import com.noresign.paboot.network.daemon.dto.SessionDto

/** 会话列表按 cwd 分组后的结果（docs/ui/mobile/pages/sessions.md §6.2）。 */
data class WorkspaceGroup(
    /** 完整 cwd，用作分组的唯一 key。 */
    val cwd: String,
    /** 展示用路径：相对当前 workspace 的子目录名，兜底为完整路径。 */
    val displayName: String,
    val sessions: List<SessionDto>,
)

/** 每组默认展示的最近会话数量。 */
const val SESSION_PAGE_SIZE: Int = 7

/** 每次点击「更多」再展开的会话数量。 */
const val SESSION_LOAD_MORE_STEP: Int = 3

/** 超过 30 天的非活跃会话不再出现在「更多」中（每组仍保底展示最近 [SESSION_PAGE_SIZE] 条）。 */
const val SESSION_HISTORY_WINDOW_MS: Long = 30L * 24 * 60 * 60 * 1000

/**
 * 过滤单个已按活跃时间倒序排列的会话分组：
 * - 前 [SESSION_PAGE_SIZE] 条保底保留（防止很久没打开的老工作区变空）；
 * - 第 [SESSION_PAGE_SIZE] 条之后仅保留近 30 天内、运行中或待审批的会话。
 */
fun filterVisibleGroupSessions(
    sessions: List<SessionDto>,
    now: Long = System.currentTimeMillis(),
): List<SessionDto> {
    val cutoff = now - SESSION_HISTORY_WINDOW_MS
    return sessions.filterIndexed { index, session ->
        index < SESSION_PAGE_SIZE ||
            session.lastActiveAt >= cutoff ||
            session.running ||
            session.waitingPermissionCount > 0
    }
}

/** 会话页可选的独立分组开关（按工作区持久化）；未勾选的并回「会话」列表。 */
data class SessionSectionPrefs(
    val cabinet: Boolean = true,
    val tasks: Boolean = true,
)

/**
 * 会话列表的最终展示结构：当前 workspace 根目录的会话平铺（组内按 [SESSION_PAGE_SIZE] 分页展开），
 * 子目录会话分组，及可选的内阁会议 / 定时任务分组。
 */
data class SessionListModel(
    val rootSessions: List<SessionDto>,
    val subGroups: List<WorkspaceGroup>,
    /** 绑定过定时任务、或本身就是任务配置会话的会话，单独成组。 */
    val taskSessions: List<SessionDto> = emptyList(),
    /** 内阁会议会话（`purpose == "cabinet"`），可选单独成组。 */
    val cabinetSessions: List<SessionDto> = emptyList(),
    /** 空间管家派发的子会话（`parentSessionId != null`），折叠成独立分组。 */
    val delegatedSessions: List<SessionDto> = emptyList(),
) {
    /**
     * 平铺后的全部会话（删除 / 重命名做乐观更新时要把列表拼回来）。放在这里而不是让
     * 调用方自己拼 `rootSessions + subGroups`：折叠段每加一处，那种写法就会漏一处。
     */
    val allSessions: List<SessionDto>
        get() = rootSessions +
            delegatedSessions +
            cabinetSessions +
            subGroups.flatMap { it.sessions } +
            taskSessions
}

private fun isTaskRelated(session: SessionDto): Boolean =
    session.scheduledTaskCount > 0 || session.purpose == "task_config"

/**
 * 把会话按 cwd 拆分：cwd 等于 [workspacePath] 的会话全部按活跃时间倒序平铺进
 * [SessionListModel.rootSessions]（UI 按 [SESSION_PAGE_SIZE] 逐批展开，不再按时间切「更早」）；
 * 其余（workspace 内子目录，例如历史数据里的导入会话）按 cwd 分组进 [SessionListModel.subGroups]。
 * 各段内部都按 lastActiveAt 倒序，子目录组间按「组内最近活跃」倒序。
 */
fun groupByCwd(
    sessions: List<SessionDto>,
    workspacePath: String?,
    sections: SessionSectionPrefs = SessionSectionPrefs(),
): SessionListModel {
    val sorted = sessions.sortedByDescending { it.lastActiveAt }
    val (taskSessions, afterTasks) = if (sections.tasks) {
        sorted.partition(::isTaskRelated)
    } else {
        emptyList<SessionDto>() to sorted
    }
    val (cabinetSessions, afterCabinet) = if (sections.cabinet) {
        afterTasks.partition { it.purpose == "cabinet" }
    } else {
        emptyList<SessionDto>() to afterTasks
    }
    val (delegatedSessions, normalSessions) = afterCabinet.partition { session ->
        val parentId = session.parentSessionId
        !parentId.isNullOrBlank() && session.waitingPermissionCount <= 0
    }
    if (workspacePath.isNullOrBlank()) {
        // 未选中 workspace 时兜底：全部按 cwd 分组（保持旧行为）。
        val groups = normalSessions
            .groupBy { it.cwd.ifBlank { "默认工作目录" } }
            .map { (cwd, list) -> WorkspaceGroup(cwd, cwd, list) }
            .sortedByDescending { group -> group.sessions.maxOf { it.lastActiveAt } }
        return SessionListModel(emptyList(), groups, taskSessions, cabinetSessions, delegatedSessions)
    }
    val rootAll = normalSessions.filter { normalize(it.cwd) == normalize(workspacePath) }
    val subGroups = normalSessions
        .filter { normalize(it.cwd) != normalize(workspacePath) }
        .groupBy { it.cwd.ifBlank { "默认工作目录" } }
        .map { (cwd, list) -> WorkspaceGroup(cwd, relativeTo(cwd, workspacePath), list) }
        .sortedByDescending { group -> group.sessions.maxOf { it.lastActiveAt } }
    return SessionListModel(rootAll, subGroups, taskSessions, cabinetSessions, delegatedSessions)
}

private fun normalize(path: String): String = path.trimEnd('/')

private fun relativeTo(path: String, workspacePath: String): String {
    val base = workspacePath.trimEnd('/')
    val p = path.trimEnd('/')
    val prefix = "$base/"
    return if (p.startsWith(prefix)) p.removePrefix(prefix) else path
}
