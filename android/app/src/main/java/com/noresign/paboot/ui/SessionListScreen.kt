package com.noresign.paboot.ui

import androidx.compose.animation.core.animate
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.IntOffset
import kotlin.math.roundToInt
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.Surface
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import com.noresign.paboot.network.daemon.dto.AgentProfileDto
import com.noresign.paboot.ui.identity.agentColor
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.ArrowDropDown
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Folder
import androidx.compose.material.icons.rounded.Groups
import androidx.compose.material.icons.rounded.MoreHoriz
import androidx.compose.material.icons.rounded.Schedule
import androidx.compose.material.icons.rounded.SubdirectoryArrowRight
import androidx.compose.material.icons.rounded.Tune
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.Dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.hilt.navigation.compose.hiltViewModel
import com.noresign.paboot.data.PendingNewSession
import com.noresign.paboot.data.WorkspaceSelection
import com.noresign.paboot.network.daemon.dto.SessionDto
import com.noresign.paboot.model.session.SessionListModel
import com.noresign.paboot.model.session.SessionSectionPrefs
import com.noresign.paboot.ui.component.AgentBadge
import com.noresign.paboot.ui.component.PullToRefreshContainer
import com.noresign.paboot.ui.component.RunningIndicator
import com.noresign.paboot.ui.component.TopBarActionButton
import com.noresign.paboot.ui.theme.CodeBody
import com.noresign.paboot.util.relativeTime
import com.noresign.paboot.viewmodel.SessionListUiState
import com.noresign.paboot.viewmodel.SessionListViewModel

@OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)
@Composable
fun SessionListScreen(
    onOpenSession: (String) -> Unit,
    onNewSession: () -> Unit,
    onReconnect: () -> Unit,
    onOpenWorkspaceOverview: (String) -> Unit,
    bottomOverlayPadding: Dp = 0.dp,
    viewModel: SessionListViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val message by viewModel.message.collectAsStateWithLifecycle()
    val renameSubmitting by viewModel.renameSubmitting.collectAsStateWithLifecycle()
    val renameError by viewModel.renameError.collectAsStateWithLifecycle()
    val refreshing by viewModel.refreshing.collectAsStateWithLifecycle()
    val workspaceBots by viewModel.workspaceBots.collectAsStateWithLifecycle()
    val directSessionsByAgent by viewModel.directSessionsByAgent.collectAsStateWithLifecycle()
    val openingBotId by viewModel.openingBotId.collectAsStateWithLifecycle()
    val sectionPrefs by viewModel.sectionPrefs.collectAsStateWithLifecycle()
    val selectedWorkspaceId by WorkspaceSelection.selectedId.collectAsStateWithLifecycle()
    val workspaces by viewModel.workspaces.collectAsStateWithLifecycle()
    // 设置页保留全部空间用于重新激活；会话页只展示已激活空间。
    val shownWorkspaces = workspaces.filter { it.enabled }
    val selectedWorkspace = workspaces.find { it.id == selectedWorkspaceId }
    // The title carries the workspace name only; the switcher is icon-only, so
    // the directory path no longer appears in the top bar.
    val workspaceTitle = selectedWorkspace?.let { workspace ->
        workspace.name.ifBlank { if (workspace.isPersonalSpace()) "个人空间" else "工作区" }
    } ?: "会话"
    var workspaceMenuOpen by remember { mutableStateOf(false) }
    val snackbarHostState = remember { SnackbarHostState() }
    var pendingRename by remember { mutableStateOf<SessionDto?>(null) }
    var renameTitle by remember { mutableStateOf("") }
    var pendingDelete by remember { mutableStateOf<SessionDto?>(null) }
    var showNewSession by remember { mutableStateOf(false) }

    LifecycleResumeEffect(Unit) {
        viewModel.refreshSilently()
        viewModel.refreshWorkspaces()
        onPauseOrDispose { }
    }
    // The ViewModel outlives this composable; refresh on tab re-entry so a
    // session that just lost its last task moves back to the normal group.
    LaunchedEffect(Unit) {
        viewModel.refreshSilently()
    }

    LaunchedEffect(message) {
        message?.let {
            snackbarHostState.showSnackbar(it)
            viewModel.consumeMessage()
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                actions = {
                    if (shownWorkspaces.isNotEmpty()) {
                        TopBarActionButton(
                            icon = Icons.Rounded.Folder,
                            contentDescription = "切换工作区",
                            onClick = { workspaceMenuOpen = true },
                            // 切换工作区是导航入口，用中性色，避免顶栏出现一块绿色。
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                },
                title = {
                    Text(
                        workspaceTitle,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                },
            )
        },
        snackbarHost = { SnackbarHost(snackbarHostState) },
        floatingActionButton = {
            FloatingActionButton(
                onClick = { showNewSession = true },
                modifier = Modifier.padding(bottom = bottomOverlayPadding),
            ) {
                Icon(Icons.Rounded.Add, contentDescription = "新建会话")
            }
        },
    ) { innerPadding ->
        // 整页跟手（见 PullToRefreshContainer）。空态 / 错误态的内容不是可滚动组件，
        // 下拉手势未必触发——所以错误态的「重试」按钮不能省。
        PullToRefreshContainer(
            isRefreshing = refreshing,
            onRefresh = viewModel::pullRefresh,
            modifier = Modifier.fillMaxSize().padding(innerPadding),
        ) {
            when (val state = uiState) {
                is SessionListUiState.Loading -> {
                    CircularProgressIndicator(modifier = Modifier.align(Alignment.Center))
                }
                is SessionListUiState.Error -> {
                    Column(
                        modifier = Modifier.align(Alignment.Center),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(16.dp),
                    ) {
                        Text(state.message, style = MaterialTheme.typography.bodyMedium)
                        OutlinedButton(onClick = viewModel::refresh) { Text("重试") }
                        // 连接层面的错（token 失效 / 地址变了）重试是没用的，给一条明确的出路
                        OutlinedButton(onClick = onReconnect) { Text("重新连接") }
                    }
                }
                is SessionListUiState.Content -> {
                    val isSessionsEmpty = state.model.rootSessions.isEmpty() &&
                        state.model.delegatedSessions.isEmpty() &&
                        state.model.cabinetSessions.isEmpty() &&
                        state.model.subGroups.isEmpty() &&
                        state.model.taskSessions.isEmpty()
                    if (isSessionsEmpty && workspaceBots.isEmpty()) {
                        Column(
                            modifier = Modifier.align(Alignment.Center),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(16.dp),
                        ) {
                            Text("还没有会话", style = MaterialTheme.typography.bodyMedium)
                            OutlinedButton(onClick = { showNewSession = true }) { Text("新建会话") }
                        }
                    } else {
                        SessionGroupedList(
                            workspaceId = selectedWorkspaceId,
                            model = state.model,
                            bots = workspaceBots,
                            directSessionsByAgent = directSessionsByAgent,
                            openingBotId = openingBotId,
                            sectionPrefs = sectionPrefs,
                            onToggleSection = viewModel::toggleSection,
                            onOpenBot = { bot -> viewModel.openDirectBot(bot, onOpenSession) },
                            onNewSessionClick = { showNewSession = true },
                            isSessionsEmpty = isSessionsEmpty,
                            bottomOverlayPadding = bottomOverlayPadding,
                            onOpenSession = onOpenSession,
                            onRename = { session ->
                                viewModel.clearRenameError()
                                renameTitle = session.title.orEmpty()
                                pendingRename = session
                            },
                            onDelete = { pendingDelete = it },
                        )
                    }
                }
            }
        }
    }

    if (workspaceMenuOpen) {
        WorkspaceSwitcherSheet(
            workspaces = shownWorkspaces,
            selectedWorkspaceId = selectedWorkspaceId,
            onSelect = { workspace ->
                workspaceMenuOpen = false
                viewModel.selectWorkspace(workspace)
            },
            onOpenOverview = { workspace ->
                workspaceMenuOpen = false
                onOpenWorkspaceOverview(workspace.id)
            },
            onDismiss = { workspaceMenuOpen = false },
        )
    }

    pendingRename?.let { session ->
        val focusRequester = remember(session.id) { FocusRequester() }
        AlertDialog(
            onDismissRequest = { if (!renameSubmitting) pendingRename = null },
            title = { Text("重命名会话") },
            text = {
                OutlinedTextField(
                    value = renameTitle,
                    onValueChange = {
                        renameTitle = it
                        viewModel.clearRenameError()
                    },
                    modifier = Modifier.fillMaxWidth().focusRequester(focusRequester),
                    label = { Text("会话名称") },
                    singleLine = true,
                    enabled = !renameSubmitting,
                    isError = renameError != null,
                    supportingText = { renameError?.let { Text(it) } },
                )
                LaunchedEffect(session.id) { focusRequester.requestFocus() }
            },
            confirmButton = {
                TextButton(
                    enabled = renameTitle.isNotBlank() && !renameSubmitting,
                    onClick = {
                        viewModel.rename(session.id, renameTitle) { pendingRename = null }
                    },
                ) { Text(if (renameSubmitting) "保存中…" else "保存") }
            },
            dismissButton = {
                TextButton(enabled = !renameSubmitting, onClick = { pendingRename = null }) { Text("取消") }
            },
        )
    }

    pendingDelete?.let { session ->
        AlertDialog(
            onDismissRequest = { pendingDelete = null },
            title = { Text("删除会话") },
            text = { Text("确定删除「${session.title ?: "未命名会话"}」吗？此操作不可恢复。") },
            confirmButton = {
                TextButton(onClick = {
                    viewModel.delete(session.id)
                    pendingDelete = null
                }) { Text("删除", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = {
                TextButton(onClick = { pendingDelete = null }) { Text("取消") }
            },
        )
    }

    if (showNewSession) {
        NewSessionSheet(
            onDismiss = { showNewSession = false },
            onCreate = { config ->
                PendingNewSession.set(
                    runtime = config.runtime,
                    workspaceId = config.workspaceId,
                    permissionMode = config.permissionMode,
                )
                showNewSession = false
                onNewSession()
            },
        )
    }

}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun SessionGroupedList(
    workspaceId: String?,
    model: SessionListModel,
    bots: List<AgentProfileDto>,
    directSessionsByAgent: Map<String, SessionDto>,
    openingBotId: String?,
    sectionPrefs: SessionSectionPrefs,
    onToggleSection: (String) -> Unit,
    onOpenBot: (AgentProfileDto) -> Unit,
    onNewSessionClick: () -> Unit,
    isSessionsEmpty: Boolean,
    bottomOverlayPadding: Dp,
    onOpenSession: (String) -> Unit,
    onRename: (SessionDto) -> Unit,
    onDelete: (SessionDto) -> Unit,
) {
    val collapsed = remember(workspaceId) { mutableStateMapOf<String, Boolean>() }
    val visibleCounts = remember(workspaceId) { mutableStateMapOf<String, Int>() }
    // 「内阁会议」默认折叠，「子会话」「定时任务」默认展开，展开状态只活在本次 composition 里。
    var delegatedCollapsed by remember(workspaceId) { mutableStateOf(false) }
    var cabinetCollapsed by remember(workspaceId) { mutableStateOf(true) }
    var taskCollapsed by remember(workspaceId) { mutableStateOf(false) }
    var botsCollapsed by remember(workspaceId) { mutableStateOf(false) }
    var sectionMenuOpen by remember { mutableStateOf(false) }
    val listState = rememberLazyListState()
    var revealedId by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(listState.isScrollInProgress) {
        if (listState.isScrollInProgress) revealedId = null
    }
    val reveal: (String?) -> Unit = { revealedId = it }

    // 当根目录会话为空时，把分组筛选按钮挂到第一个实际渲染的分组头上，避免出现空的「会话 0」。
    val filterHostKey: String? = when {
        model.rootSessions.isNotEmpty() -> "root"
        model.delegatedSessions.isNotEmpty() -> "delegated"
        model.cabinetSessions.isNotEmpty() -> "cabinet"
        model.subGroups.isNotEmpty() -> "cwd-${model.subGroups.first().cwd}"
        model.taskSessions.isNotEmpty() -> "tasks"
        else -> null
    }

    LazyColumn(
        state = listState,
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(
            start = 16.dp,
            top = 12.dp,
            end = 16.dp,
            bottom = 16.dp + bottomOverlayPadding,
        ),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (bots.isNotEmpty()) {
            item(key = "direct-bots-strip") {
                DirectBotsStrip(
                    bots = bots,
                    directSessionsByAgent = directSessionsByAgent,
                    openingBotId = openingBotId,
                    collapsed = botsCollapsed,
                    onToggleCollapse = { botsCollapsed = !botsCollapsed },
                    onOpenBot = onOpenBot,
                )
            }
        }
        if (model.rootSessions.isNotEmpty()) {
            item(key = "sessions-section-header") {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(top = if (bots.isNotEmpty()) 4.dp else 0.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = "会话",
                        style = MaterialTheme.typography.labelLarge,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Spacer(Modifier.weight(1f))
                    SessionSectionFilterButton(
                        expanded = sectionMenuOpen,
                        onExpandedChange = { sectionMenuOpen = it },
                        sectionPrefs = sectionPrefs,
                        onToggleSection = onToggleSection,
                    )
                }
            }
        }
        if (isSessionsEmpty) {
            item(key = "empty-sessions") {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = 48.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    Text(
                        "还没有普通会话",
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    OutlinedButton(onClick = onNewSessionClick) { Text("新建会话") }
                }
            }
        }
        paginatedSessionCards(
            "root",
            com.noresign.paboot.model.session.filterVisibleGroupSessions(model.rootSessions),
            visibleCounts,
            revealedId,
            reveal,
            onOpenSession,
            onRename,
            onDelete,
        )
        if (model.delegatedSessions.isNotEmpty()) {
            val visibleDelegated = com.noresign.paboot.model.session.filterVisibleGroupSessions(model.delegatedSessions)
            stickyHeader(key = "delegated") {
                CollapsibleHeader(
                    label = "子会话",
                    collapsed = delegatedCollapsed,
                    onToggle = { delegatedCollapsed = !delegatedCollapsed },
                    icon = Icons.Rounded.SubdirectoryArrowRight,
                    labelStyle = MaterialTheme.typography.labelLarge,
                    trailing = if (filterHostKey == "delegated") {
                        {
                            SessionSectionFilterButton(
                                expanded = sectionMenuOpen,
                                onExpandedChange = { sectionMenuOpen = it },
                                sectionPrefs = sectionPrefs,
                                onToggleSection = onToggleSection,
                            )
                        }
                    } else {
                        null
                    },
                )
            }
            if (!delegatedCollapsed) {
                paginatedSessionCards("delegated", visibleDelegated, visibleCounts, revealedId, reveal, onOpenSession, onRename, onDelete)
            }
        }
        if (model.cabinetSessions.isNotEmpty()) {
            val visibleCabinet = com.noresign.paboot.model.session.filterVisibleGroupSessions(model.cabinetSessions)
            stickyHeader(key = "cabinet") {
                CollapsibleHeader(
                    label = "内阁会议",
                    collapsed = cabinetCollapsed,
                    onToggle = { cabinetCollapsed = !cabinetCollapsed },
                    icon = Icons.Rounded.Groups,
                    labelStyle = MaterialTheme.typography.labelLarge,
                    trailing = if (filterHostKey == "cabinet") {
                        {
                            SessionSectionFilterButton(
                                expanded = sectionMenuOpen,
                                onExpandedChange = { sectionMenuOpen = it },
                                sectionPrefs = sectionPrefs,
                                onToggleSection = onToggleSection,
                            )
                        }
                    } else {
                        null
                    },
                )
            }
            if (!cabinetCollapsed) {
                paginatedSessionCards("cabinet", visibleCabinet, visibleCounts, revealedId, reveal, onOpenSession, onRename, onDelete)
            }
        }
        model.subGroups.forEach { group ->
            val groupKey = "cwd-${group.cwd}"
            val isCollapsed = collapsed[group.cwd] ?: true
            val visibleGroup = com.noresign.paboot.model.session.filterVisibleGroupSessions(group.sessions)
            stickyHeader(key = groupKey) {
                CollapsibleHeader(
                    label = group.displayName,
                    collapsed = isCollapsed,
                    onToggle = { collapsed[group.cwd] = !isCollapsed },
                    icon = Icons.Rounded.Folder,
                    labelStyle = CodeBody.copy(color = MaterialTheme.colorScheme.onSurfaceVariant),
                    trailing = if (filterHostKey == groupKey) {
                        {
                            SessionSectionFilterButton(
                                expanded = sectionMenuOpen,
                                onExpandedChange = { sectionMenuOpen = it },
                                sectionPrefs = sectionPrefs,
                                onToggleSection = onToggleSection,
                            )
                        }
                    } else {
                        null
                    },
                )
            }
            if (!isCollapsed) {
                paginatedSessionCards(groupKey, visibleGroup, visibleCounts, revealedId, reveal, onOpenSession, onRename, onDelete)
            }
        }
        if (model.taskSessions.isNotEmpty()) {
            stickyHeader(key = "tasks") {
                CollapsibleHeader(
                    label = "定时任务",
                    collapsed = taskCollapsed,
                    onToggle = { taskCollapsed = !taskCollapsed },
                    icon = Icons.Rounded.Schedule,
                    labelStyle = MaterialTheme.typography.labelLarge,
                    trailing = if (filterHostKey == "tasks") {
                        {
                            SessionSectionFilterButton(
                                expanded = sectionMenuOpen,
                                onExpandedChange = { sectionMenuOpen = it },
                                sectionPrefs = sectionPrefs,
                                onToggleSection = onToggleSection,
                            )
                        }
                    } else {
                        null
                    },
                )
            }
            if (!taskCollapsed) {
                paginatedSessionCards("tasks", model.taskSessions, visibleCounts, revealedId, reveal, onOpenSession, onRename, onDelete)
            }
        }
    }
}

/** 分组内分页展示：默认显示最近 7 个会话，超出时在组尾居中显示轻量「更多」按钮，每次点击再展开 7 个。 */
private fun LazyListScope.paginatedSessionCards(
    groupKey: String,
    sessions: List<SessionDto>,
    visibleCounts: MutableMap<String, Int>,
    revealedId: String?,
    onReveal: (String?) -> Unit,
    onOpenSession: (String) -> Unit,
    onRename: (SessionDto) -> Unit,
    onDelete: (SessionDto) -> Unit,
) {
    val limit = visibleCounts[groupKey] ?: com.noresign.paboot.model.session.SESSION_PAGE_SIZE
    val shown = sessions.take(limit)
    items(shown, key = { it.id }) { session ->
        SessionCard(
            session = session,
            revealed = revealedId == session.id,
            onRevealChange = { revealed -> onReveal(if (revealed) session.id else null) },
            onClick = { if (revealedId != null) onReveal(null) else onOpenSession(session.id) },
            onRename = {
                onReveal(null)
                onRename(session)
            },
            onDelete = {
                onReveal(null)
                onDelete(session)
            },
        )
    }
    if (sessions.size > shown.size) {
        item(key = "more-$groupKey") {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = 2.dp),
                contentAlignment = Alignment.Center,
            ) {
                Row(
                    modifier = Modifier
                        .clip(CircleShape)
                        .clickable {
                            visibleCounts[groupKey] = limit + com.noresign.paboot.model.session.SESSION_LOAD_MORE_STEP
                        }
                        .padding(horizontal = 12.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Icon(
                        imageVector = Icons.Rounded.MoreHoriz,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.58f),
                        modifier = Modifier.size(14.dp),
                    )
                    Text(
                        text = "更多",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.58f),
                    )
                }
            }
        }
    }
}

/**
 * 可折叠的段头（图标 + 文案 + 条数徽章 + 旋转三角指示器）。
 * 吸顶时要盖住下面的内容，所以自带不透明背景。
 */
@Composable
private fun SessionSectionFilterButton(
    expanded: Boolean,
    onExpandedChange: (Boolean) -> Unit,
    sectionPrefs: SessionSectionPrefs,
    onToggleSection: (String) -> Unit,
) {
    Box {
        IconButton(
            onClick = { onExpandedChange(true) },
            modifier = Modifier.size(32.dp),
        ) {
            Icon(
                imageVector = Icons.Rounded.Tune,
                contentDescription = "会话分组显示",
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.size(18.dp),
            )
        }
        DropdownMenu(
            expanded = expanded,
            onDismissRequest = { onExpandedChange(false) },
        ) {
            DropdownMenuItem(
                text = { Text("会话") },
                enabled = false,
                trailingIcon = {
                    Icon(
                        Icons.Rounded.Check,
                        contentDescription = "已选中",
                        tint = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.size(16.dp),
                    )
                },
                onClick = {},
            )
            listOf(
                Triple("cabinet", "内阁会议", sectionPrefs.cabinet),
                Triple("tasks", "定时任务", sectionPrefs.tasks),
            ).forEach { (id, label, checked) ->
                DropdownMenuItem(
                    text = { Text(label) },
                    trailingIcon = if (checked) {
                        {
                            Icon(
                                Icons.Rounded.Check,
                                contentDescription = "已选中",
                                tint = MaterialTheme.colorScheme.primary,
                                modifier = Modifier.size(16.dp),
                            )
                        }
                    } else {
                        null
                    },
                    onClick = { onToggleSection(id) },
                )
            }
        }
    }
}

@Composable
private fun CollapsibleHeader(
    label: String,
    collapsed: Boolean,
    onToggle: () -> Unit,
    icon: ImageVector,
    labelStyle: TextStyle,
    trailing: (@Composable () -> Unit)? = null,
) {
    val caretRotation by animateFloatAsState(
        targetValue = if (collapsed) -90f else 0f,
        animationSpec = tween(durationMillis = 160),
        label = "section-caret",
    )
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.background)
            .clickable(onClick = onToggle)
            .padding(top = 12.dp, bottom = 4.dp),
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(15.dp),
        )
        Spacer(modifier = Modifier.width(8.dp))
        Text(
            text = label,
            style = labelStyle,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        Spacer(modifier = Modifier.width(8.dp))
        if (trailing != null) {
            trailing()
            Spacer(modifier = Modifier.width(4.dp))
        }
        Icon(
            imageVector = Icons.Rounded.ArrowDropDown,
            contentDescription = if (collapsed) "展开" else "收起",
            tint = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.72f),
            modifier = Modifier.size(18.dp).rotate(caretRotation),
        )
    }
}

@Composable
private fun SessionCard(
    session: SessionDto,
    revealed: Boolean,
    onRevealChange: (Boolean) -> Unit,
    onClick: () -> Unit,
    onRename: () -> Unit,
    onDelete: () -> Unit,
) {
    val hasWaiting = session.waitingPermissionCount > 0
    val border = when {
        hasWaiting -> BorderStroke(1.dp, MaterialTheme.colorScheme.error)
        session.running -> BorderStroke(1.dp, MaterialTheme.colorScheme.primary)
        else -> BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)
    }

    SwipeSessionCard(revealed, onRevealChange, onRename, onDelete) {
        Card(
            modifier = Modifier
                .fillMaxWidth()
                .clickable(onClick = onClick),
            border = border,
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        ) {
            Column(
                modifier = Modifier.fillMaxWidth().padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (session.running) {
                        RunningIndicator()
                        Spacer(modifier = Modifier.width(8.dp))
                    }
                    Text(
                        text = session.title ?: "未命名会话",
                        style = MaterialTheme.typography.titleMedium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(
                        text = relativeTime(session.lastActiveAt),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    AgentBadge(runtimeId = session.runtime)
                    if (hasWaiting) {
                        Surface(
                            shape = RoundedCornerShape(999.dp),
                            color = MaterialTheme.colorScheme.errorContainer,
                        ) {
                            Text(
                                text = "待审批 ${session.waitingPermissionCount}",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onErrorContainer,
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
                            )
                        }
                    }
                }
                if (session.scheduledTaskCount > 0 || session.purpose == "task_config") {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(
                            Icons.Rounded.Schedule,
                            contentDescription = null,
                            modifier = Modifier.size(14.dp),
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Spacer(modifier = Modifier.width(6.dp))
                        Text(
                            if (session.scheduledTaskCount > 0) {
                                "${session.scheduledTaskCount} 个定时任务"
                            } else {
                                "定时任务配置"
                            },
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
    }
}

/** Swipe reveals actions; releasing the card never deletes or renames it. */
@Composable
private fun SwipeSessionCard(
    revealed: Boolean,
    onRevealChange: (Boolean) -> Unit,
    onRename: () -> Unit,
    onDelete: () -> Unit,
    content: @Composable () -> Unit,
) {
    val actionWidth = 80.dp
    val actionPx = with(LocalDensity.current) { (actionWidth * 2).toPx() }
    var offsetX by remember { mutableFloatStateOf(0f) }
    var dragging by remember { mutableStateOf(false) }
    var settle by remember { mutableIntStateOf(0) }

    LaunchedEffect(revealed, settle, actionPx, dragging) {
        if (!dragging) {
            animate(offsetX, if (revealed) -actionPx else 0f, animationSpec = tween(180)) { value, _ ->
                offsetX = value
            }
        }
    }

    Box(modifier = Modifier.clip(RoundedCornerShape(12.dp))) {
        if (offsetX < 0f) {
            Row(
                modifier = Modifier.matchParentSize(),
                horizontalArrangement = Arrangement.End,
            ) {
                Box(
                    modifier = Modifier.width(actionWidth).fillMaxHeight()
                        .background(MaterialTheme.colorScheme.primary)
                        .clickable(onClick = onRename),
                    contentAlignment = Alignment.Center,
                ) {
                    Text("重命名", color = MaterialTheme.colorScheme.onPrimary)
                }
                Box(
                    modifier = Modifier.width(actionWidth).fillMaxHeight()
                        .background(MaterialTheme.colorScheme.error)
                        .clickable(onClick = onDelete),
                    contentAlignment = Alignment.Center,
                ) {
                    Text("删除", color = MaterialTheme.colorScheme.onError)
                }
            }
        }
        Box(
            modifier = Modifier.offset { IntOffset(offsetX.roundToInt(), 0) }
                .draggable(
                    orientation = Orientation.Horizontal,
                    state = rememberDraggableState { delta ->
                        offsetX = (offsetX + delta).coerceIn(-actionPx, 0f)
                    },
                    onDragStarted = { dragging = true },
                    onDragStopped = { velocity ->
                        val open = when {
                            velocity < -800f -> true
                            velocity > 800f -> false
                            else -> offsetX < -actionPx / 2f
                        }
                        onRevealChange(open)
                        dragging = false
                        settle += 1
                    },
                ),
        ) { content() }
    }
}

/**
 * 会话页顶部的横向 Bots 头像条：点击头像直接进入对应 Bot 的 1:1 常驻对话。
 */
@Composable
private fun DirectBotsStrip(
    bots: List<AgentProfileDto>,
    directSessionsByAgent: Map<String, SessionDto>,
    openingBotId: String?,
    collapsed: Boolean,
    onToggleCollapse: () -> Unit,
    onOpenBot: (AgentProfileDto) -> Unit,
) {
    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(8.dp))
                .clickable(onClick = onToggleCollapse)
                .padding(vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(
                text = "Bots",
                style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(Modifier.weight(1f))
            val botsCaretRotation by animateFloatAsState(
                targetValue = if (collapsed) -90f else 0f,
                animationSpec = tween(durationMillis = 160),
                label = "bots-caret",
            )
            Icon(
                imageVector = Icons.Rounded.ArrowDropDown,
                contentDescription = if (collapsed) "展开 Bots" else "收起 Bots",
                tint = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.72f),
                modifier = Modifier.size(18.dp).rotate(botsCaretRotation),
            )
        }
        if (!collapsed) {
            LazyRow(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                items(bots, key = { it.id }) { bot ->
                    val directSession = directSessionsByAgent[bot.id]
                    val isRunning = directSession?.running == true
                    val isOpening = openingBotId == bot.id
                    val isOffline = !bot.available && bot.kind != "peer"
                    val tint = agentColor(bot.id)
                    val initial = bot.name.trim().firstOrNull()?.toString() ?: "B"
                    Column(
                        modifier = Modifier
                            .width(66.dp)
                            .clip(RoundedCornerShape(12.dp))
                            .clickable(enabled = openingBotId == null) { onOpenBot(bot) }
                            .padding(vertical = 2.dp, horizontal = 2.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Surface(
                                modifier = Modifier.size(44.dp),
                                shape = RoundedCornerShape(14.dp),
                                color = tint.copy(alpha = if (isOffline) 0.08f else 0.14f),
                                border = BorderStroke(
                                    width = 1.dp,
                                    color = if (isRunning) tint else tint.copy(alpha = if (isOffline) 0.18f else 0.30f),
                                ),
                            ) {
                                Box(contentAlignment = Alignment.Center) {
                                    if (isOpening) {
                                        CircularProgressIndicator(
                                            modifier = Modifier.size(18.dp),
                                            strokeWidth = 2.dp,
                                            color = tint,
                                        )
                                    } else {
                                        Text(
                                            text = initial,
                                            style = MaterialTheme.typography.titleMedium,
                                            fontWeight = FontWeight.SemiBold,
                                            color = tint,
                                        )
                                    }
                                }
                            }
                            if (isRunning && !isOpening) {
                                Box(
                                    modifier = Modifier
                                        .align(Alignment.BottomEnd)
                                        .size(11.dp)
                                        .clip(CircleShape)
                                        .background(MaterialTheme.colorScheme.surface)
                                        .padding(2.dp)
                                        .clip(CircleShape)
                                        .background(MaterialTheme.colorScheme.primary),
                                )
                            } else if (bot.systemRole == "space_manager" && !isOpening) {
                                Surface(
                                    modifier = Modifier.align(Alignment.BottomEnd),
                                    shape = CircleShape,
                                    color = MaterialTheme.colorScheme.primaryContainer,
                                    border = BorderStroke(1.dp, MaterialTheme.colorScheme.surface),
                                ) {
                                    Text(
                                        text = "管",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onPrimaryContainer,
                                        modifier = Modifier.padding(horizontal = 4.dp, vertical = 0.dp),
                                    )
                                }
                            }
                        }
                        Text(
                            text = bot.name,
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurface,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            textAlign = TextAlign.Center,
                            modifier = Modifier.widthIn(max = 62.dp),
                        )
                    }
                }
            }
        }
    }
}
