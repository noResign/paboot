package com.noresign.paboot.navigation

import androidx.compose.runtime.remember
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.navigation.NavController
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import androidx.navigation.toRoute
import com.noresign.paboot.ui.BotManagementScreen
import com.noresign.paboot.ui.ChatScreen
import com.noresign.paboot.ui.KnowledgeScreen
import com.noresign.paboot.ui.MainScreen
import com.noresign.paboot.ui.McpSkillScreen
import com.noresign.paboot.ui.MemoryScreen
import com.noresign.paboot.ui.ProviderManagementScreen
import com.noresign.paboot.ui.WorkspaceManagementScreen
import com.noresign.paboot.ui.WorkspaceOverviewScreen
import com.noresign.paboot.viewmodel.SessionListViewModel

fun NavGraphBuilder.mainNavGraph(navController: NavController) {
    composable<AppRoutes.Main> {
        MainScreen(
            onOpenSession = { id -> navController.navigateToConversation(id) },
            onNewSession = { navController.navigateToConversation(null) },
            onReconnect = { navController.navigateToConnect() },
            onManageWorkspaces = { navController.navigateToWorkspaces() },
            onManageBots = { id -> navController.navigateToBots(id) },
            onManageProviders = { navController.navigateToProviders() },
            onManageMcpSkills = { id -> navController.navigateToMcpSkills(id) },
            onOpenWorkspaceOverview = { id -> navController.navigateToWorkspaceOverview(id) },
        )
    }

    composable<AppRoutes.McpSkills> { entry ->
        val route = entry.toRoute<AppRoutes.McpSkills>()
        McpSkillScreen(
            workspaceId = route.workspaceId,
            onBack = { navController.popBackStack() },
        )
    }

    composable<AppRoutes.Bots> { entry ->
        val route = entry.toRoute<AppRoutes.Bots>()
        BotManagementScreen(
            initialWorkspaceId = route.workspaceId,
            onBack = { navController.popBackStack() },
        )
    }

    composable<AppRoutes.WorkspaceOverview> { entry ->
        val route = entry.toRoute<AppRoutes.WorkspaceOverview>()
        // Reuse the main tab's VM so the overview reads the same workspace list
        // and session counts without a second network round trip.
        val mainEntry = remember(entry) { navController.getBackStackEntry<AppRoutes.Main>() }
        val sessionViewModel: SessionListViewModel = hiltViewModel(mainEntry)
        WorkspaceOverviewScreen(
            workspaceId = route.workspaceId,
            viewModel = sessionViewModel,
            onBack = { navController.popBackStack() },
            onOpenKnowledge = { id -> navController.navigateToKnowledge(id) },
            onOpenMemory = { id -> navController.navigateToMemory(id) },
        )
    }

    composable<AppRoutes.Memory> { entry ->
        val route = entry.toRoute<AppRoutes.Memory>()
        MemoryScreen(
            workspaceId = route.workspaceId,
            onBack = { navController.popBackStack() },
        )
    }

    composable<AppRoutes.Knowledge> { entry ->
        val route = entry.toRoute<AppRoutes.Knowledge>()
        KnowledgeScreen(
            workspaceId = route.workspaceId,
            onBack = { navController.popBackStack() },
        )
    }

    composable<AppRoutes.Workspaces> {
        WorkspaceManagementScreen(onBack = { navController.popBackStack() })
    }

    composable<AppRoutes.Providers> {
        ProviderManagementScreen(onBack = { navController.popBackStack() })
    }

    composable<AppRoutes.Conversation> { entry ->
        val route = entry.toRoute<AppRoutes.Conversation>()
        ChatScreen(
            sessionId = route.sessionId,
            onBack = { navController.popBackStack() },
            onReconnect = { navController.navigateToConnect() },
            onManageWorkspaces = { navController.navigateToWorkspaces() },
            onManageBots = { id -> navController.navigateToBots(id) },
            onManageProviders = { navController.navigateToProviders() },
            onManageMcpSkills = { id -> navController.navigateToMcpSkills(id) },
            onOpenSession = { id -> navController.navigateToConversation(id) },
        )
    }
}
