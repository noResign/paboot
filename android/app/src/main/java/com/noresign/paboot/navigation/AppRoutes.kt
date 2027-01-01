package com.noresign.paboot.navigation

import androidx.navigation.NavController
import kotlinx.serialization.Serializable

/** 类型安全导航路由（Navigation Compose 2.8+）。 */
@Serializable
sealed interface AppRoutes {

    @Serializable
    data object Connect : AppRoutes

    @Serializable
    data object Main : AppRoutes

    @Serializable
    data object Workspaces : AppRoutes

    @Serializable
    data object Providers : AppRoutes

    /** Read-only workspace overview. A full page, not a bottom sheet. */
    @Serializable
    data class WorkspaceOverview(val workspaceId: String) : AppRoutes

    /** K0 knowledge list/detail. A full page, not a bottom sheet. */
    @Serializable
    data class Knowledge(val workspaceId: String) : AppRoutes

    /** Memory M0「关于你」：life claims read + correct / forget. */
    @Serializable
    data class Memory(val workspaceId: String) : AppRoutes

    /** 用户自定义 MCP server 与技能；workspaceId 为空 = 只显示全局技能。 */
    @Serializable
    data class McpSkills(val workspaceId: String? = null) : AppRoutes

    /** 工作区 Bots 管理页；workspaceId 为空 = 落到当前选中工作区。 */
    @Serializable
    data class Bots(val workspaceId: String? = null) : AppRoutes

    /** 聊天详情；`sessionId` 为空 = 新会话。 */
    @Serializable
    data class Conversation(val sessionId: String? = null) : AppRoutes
}

fun NavController.navigateToMain() {
    navigate(AppRoutes.Main) {
        popUpTo<AppRoutes.Connect> { inclusive = true }
    }
}

fun NavController.navigateToConversation(sessionId: String?) {
    navigate(AppRoutes.Conversation(sessionId?.takeIf { it.isNotBlank() }))
}

fun NavController.navigateToConnect() {
    navigate(AppRoutes.Connect) {
        // 清掉 MAIN 及其之上的返回栈，回到连接门禁
        popUpTo<AppRoutes.Main> { inclusive = true }
    }
}

fun NavController.navigateToWorkspaces() {
    navigate(AppRoutes.Workspaces)
}

fun NavController.navigateToProviders() {
    navigate(AppRoutes.Providers)
}

fun NavController.navigateToWorkspaceOverview(workspaceId: String) {
    navigate(AppRoutes.WorkspaceOverview(workspaceId))
}

fun NavController.navigateToKnowledge(workspaceId: String) {
    navigate(AppRoutes.Knowledge(workspaceId))
}

fun NavController.navigateToMemory(workspaceId: String) {
    navigate(AppRoutes.Memory(workspaceId))
}

fun NavController.navigateToMcpSkills(workspaceId: String?) {
    navigate(AppRoutes.McpSkills(workspaceId?.takeIf { it.isNotBlank() }))
}

fun NavController.navigateToBots(workspaceId: String?) {
    navigate(AppRoutes.Bots(workspaceId?.takeIf { it.isNotBlank() }))
}
