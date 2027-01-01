package com.noresign.paboot.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.FilterAlt
import androidx.compose.material.icons.rounded.FilterAltOff
import androidx.compose.material.icons.rounded.Folder
import androidx.compose.material.icons.rounded.Visibility
import androidx.compose.material.icons.rounded.VisibilityOff
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.noresign.paboot.data.WorkspaceSelection
import com.noresign.paboot.network.daemon.dto.ChangedFileDto
import com.noresign.paboot.ui.component.PullToRefreshContainer
import com.noresign.paboot.ui.component.SegmentedTabs
import com.noresign.paboot.ui.component.TopBarActionButton
import com.noresign.paboot.ui.files.DiffScreen
import com.noresign.paboot.ui.files.FileBrowserContent
import com.noresign.paboot.ui.files.FileContentScreen
import com.noresign.paboot.ui.files.FilesErrorContent
import com.noresign.paboot.ui.files.fileName
import com.noresign.paboot.viewmodel.FilesMode
import com.noresign.paboot.viewmodel.FilesUiState
import com.noresign.paboot.viewmodel.FilesViewModel

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun FilesScreen(
    bottomOverlayPadding: Dp = 0.dp,
    viewModel: FilesViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val mode by viewModel.mode.collectAsStateWithLifecycle()
    val diffState by viewModel.diffState.collectAsStateWithLifecycle()
    val fileBrowser by viewModel.fileBrowser.collectAsStateWithLifecycle()
    val fileContent by viewModel.fileContent.collectAsStateWithLifecycle()
    val media by viewModel.media.collectAsStateWithLifecycle()
    val selectedWorkspacePath by WorkspaceSelection.selectedPath.collectAsStateWithLifecycle()
    val selectedWorkspaceFamily by WorkspaceSelection.selectedFamily.collectAsStateWithLifecycle()
    val root by viewModel.root.collectAsStateWithLifecycle()
    val knownRoots by viewModel.knownRoots.collectAsStateWithLifecycle()
    val shortcuts by viewModel.shortcuts.collectAsStateWithLifecycle()
    val rootPicker by viewModel.rootPicker.collectAsStateWithLifecycle()
    val rootError by viewModel.rootError.collectAsStateWithLifecycle()
    val refreshing by viewModel.refreshing.collectAsStateWithLifecycle()
    var fileBrowserQuery by rememberSaveable { mutableStateOf("") }
    val currentRoot = root ?: selectedWorkspacePath.orEmpty()
    val focusManager = LocalFocusManager.current
    val keyboardController = LocalSoftwareKeyboardController.current
    val dismissInput: () -> Unit = {
        focusManager.clearFocus()
        keyboardController?.hide()
    }

    // 每次进入文件 Tab 自动拉一次：agent 在后台改了文件、或别处动了 tab 行，
    // 切回来就能看到，不用手点「刷新」。切走时本页会离开 composition，切回来再触发。
    LaunchedEffect(Unit) { viewModel.refresh() }

    // 文本 / diff / 媒体都是本页内的浮层，不是导航目的地（见下面的 when）。不拦返回键的话，
    // 系统返回会冒泡到 NavHost，把 MAIN 弹掉——表现就是「在文件详情里按返回直接退出 App」。
    // 按渲染优先级逐个关（媒体 > 文本 > diff）：从 diff 再点开全文时 fileContent 叠在
    // diffState 之上，关掉文本正好回到刚才那张 diff。
    val hasDetail = media != null || fileContent != null || diffState != null
    BackHandler(enabled = hasDetail) {
        when {
            media != null -> viewModel.closeMedia()
            fileContent != null -> viewModel.closeFile()
            diffState != null -> viewModel.closeDiff()
        }
    }

    when {
        // 媒体预览排在最前：它是从「全部文件」点进来的最上层浮层（和文本/diff 互斥）。
        media != null -> MediaViewerScreen(
            state = media!!,
            client = viewModel.mediaClient(),
            onBack = viewModel::closeMedia,
            bottomOverlayPadding = bottomOverlayPadding,
        )
        fileContent != null -> FileContentScreen(
            state = fileContent!!,
            onBack = viewModel::closeFile,
            bottomOverlayPadding = bottomOverlayPadding,
        )
        diffState != null -> DiffScreen(
            state = diffState!!,
            onBack = viewModel::closeDiff,
            onOpenFullFile = viewModel::openDiffFileContent,
            bottomOverlayPadding = bottomOverlayPadding,
        )
        else -> Scaffold(
            topBar = {
                TopAppBar(
                    title = {
                        Column {
                            Text("文件")
                            // 个人空间的主目录是内部实现细节，不作为路径展示。
                            selectedWorkspacePath
                                ?.takeIf { selectedWorkspaceFamily != "life" }
                                ?.let {
                                    Text(
                                        it,
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                        }
                    },
                    // 没有「刷新」按钮：每次进入本 tab 会自动拉一次（见上面的 LaunchedEffect）。
                    actions = {
                        if (mode == FilesMode.All) {
                            TopBarActionButton(
                                icon = if (fileBrowser.showHidden) {
                                    Icons.Rounded.VisibilityOff
                                } else {
                                    Icons.Rounded.Visibility
                                },
                                contentDescription = if (fileBrowser.showHidden) "隐藏隐藏项" else "显示隐藏项",
                                onClick = { dismissInput(); viewModel.toggleShowHidden() },
                            )
                            TopBarActionButton(
                                icon = if (fileBrowser.showIgnored) {
                                    Icons.Rounded.FilterAltOff
                                } else {
                                    Icons.Rounded.FilterAlt
                                },
                                contentDescription = if (fileBrowser.showIgnored) "隐藏忽略项" else "显示忽略项",
                                onClick = { dismissInput(); viewModel.toggleShowIgnored() },
                            )
                        }
                    },
                )
            },
        ) { innerPadding ->
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(innerPadding),
            ) {
                SegmentedTabs(
                    labels = listOf("改动", "全部文件"),
                    selectedIndex = if (mode == FilesMode.Changes) 0 else 1,
                    modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp),
                    onSelect = { index ->
                        viewModel.selectMode(if (index == 0) FilesMode.Changes else FilesMode.All)
                    },
                )
                RootBar(
                    root = currentRoot,
                    knownRoots = knownRoots,
                    shortcuts = shortcuts,
                    error = rootError,
                    onSelectRoot = viewModel::selectRoot,
                    onAddRoot = viewModel::openAddShortcutPicker,
                    onRemoveShortcut = viewModel::removeShortcut,
                    onDismissError = viewModel::dismissRootError,
                )
                // 下拉刷新只包住列表区：分段控制和根栏在它上面，不参与下拉手势。
                PullToRefreshContainer(
                    isRefreshing = refreshing,
                    onRefresh = viewModel::pullRefresh,
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                ) {
                    when (mode) {
                        FilesMode.Changes -> ChangesContent(
                            state = uiState,
                            bottomOverlayPadding = bottomOverlayPadding,
                            onRetry = viewModel::refresh,
                            onOpen = viewModel::openDiff,
                            onOpenRepo = viewModel::openChildDir,
                        )
                        FilesMode.All -> FileBrowserContent(
                            state = fileBrowser,
                            bottomOverlayPadding = bottomOverlayPadding,
                            query = fileBrowserQuery,
                            onQueryChange = { fileBrowserQuery = it },
                            onBrowse = { fileBrowserQuery = ""; viewModel.browse(it) },
                            onLoadMore = viewModel::loadMore,
                            onOpenFile = viewModel::openFile,
                            onRetry = viewModel::refresh,
                        )
                    }
                }
            }
    }
    }

    // 目录选择器：绝对路径浏览（复用工作区管理页的那个），所以能选到工作区之外。
    // 确认后加成浏览书签并切过去——不改权限，所以不禁用「已是工作区」的目录。
    rootPicker?.let { picker ->
        DirectoryPickerDialog(
            state = picker,
            onDismiss = viewModel::closeRootPicker,
            onBrowse = viewModel::pickupRootDir,
            onToggleHidden = viewModel::toggleRootPickerHidden,
            onSelect = viewModel::confirmRootPick,
            title = "添加浏览目录",
            selectLabel = "加为快捷（不改权限）",
            selectEnabled = true,
        )
    }
}

/**
 * 当前浏览根 + tab 行。tab 有两类，视觉上区别对待：
 * - **工作区的根**（主目录、附加目录）——只在别处管理，这里不可删；
 * - **浏览书签**（`shortcuts`）——纯便利入口，带「×」可就地移除，不涉及 agent 权限。
 * 末尾「+ 目录」是**唯一的**新增入口：选中即加成书签并切过去（导航与收藏合一）。
 */
@Composable
private fun RootBar(
    root: String,
    knownRoots: List<String>,
    shortcuts: List<String>,
    error: String?,
    onSelectRoot: (String?) -> Unit,
    onAddRoot: () -> Unit,
    onRemoveShortcut: (String) -> Unit,
    onDismissError: () -> Unit,
) {
    val chipState = rememberLazyListState()
    val chipCount = knownRoots.size + shortcuts.size
    val activeIndex = knownRoots.indexOf(root).takeIf { it >= 0 }
        ?: shortcuts.indexOf(root).let { if (it >= 0) knownRoots.size + it else -1 }

    // 切根时把高亮的 chip 滚进视野，否则 tab 多了以后当前栏在屏幕外，看不出去在哪。
    // 已经可见就不动，避免每次进入页面都平白滚一下。
    LaunchedEffect(activeIndex, chipCount) {
        if (activeIndex < 0) return@LaunchedEffect
        val visible = chipState.layoutInfo.visibleItemsInfo.any { it.index == activeIndex }
        if (!visible) chipState.animateScrollToItem(activeIndex)
    }

    Column(modifier = Modifier.fillMaxWidth()) {
        // chips 在左边滚动，「+ 目录」钉在右边不参与滚动——否则 tab 一多它就被挤出屏幕，
        // 想加新目录得先滑到底。行始终渲染，即使一个附加目录/书签都还没有。
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(36.dp)
                .padding(horizontal = 20.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            LazyRow(
                state = chipState,
                modifier = Modifier.weight(1f),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                items(knownRoots) { candidate ->
                    RootChip(
                        label = rootLabel(candidate),
                        selected = candidate == root,
                        onSelect = { onSelectRoot(candidate) },
                    )
                }
                items(shortcuts) { candidate ->
                    RootChip(
                        label = rootLabel(candidate),
                        selected = candidate == root,
                        onSelect = { onSelectRoot(candidate) },
                        onRemove = { onRemoveShortcut(candidate) },
                    )
                }
            }
            Text(
                "+ 目录",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.primary,
                maxLines = 1,
                modifier = Modifier
                    .clickable { onAddRoot() }
                    .padding(start = 12.dp, top = 4.dp, bottom = 4.dp),
            )
        }
        error?.let { message ->
            Row(
                modifier = Modifier.padding(horizontal = 20.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    message,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.error,
                    maxLines = 2,
                    modifier = Modifier.weight(1f),
                )
                Text(
                    "知道了",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier
                        .clickable { onDismissError() }
                        .padding(start = 8.dp, top = 4.dp, bottom = 4.dp),
                )
            }
        }
    }
}

/** 根栏胶囊：与 iOS 的 FileRootBarView 一致（28dp 高、14dp 圆角、选中浅主色底）。 */
@Composable
private fun RootChip(
    label: String,
    selected: Boolean,
    onSelect: () -> Unit,
    onRemove: (() -> Unit)? = null,
) {
    Row(
        modifier = Modifier
            .height(28.dp)
            .clip(RoundedCornerShape(14.dp))
            .background(
                if (selected) MaterialTheme.colorScheme.primaryContainer
                else MaterialTheme.colorScheme.surface
            )
            .clickable(onClick = onSelect)
            .padding(start = 12.dp, end = if (onRemove != null) 4.dp else 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            label,
            style = MaterialTheme.typography.labelSmall,
            color = if (selected) MaterialTheme.colorScheme.primary
            else MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        if (onRemove != null) {
            Spacer(modifier = Modifier.width(2.dp))
            Text(
                "×",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier
                    .clickable(onClick = onRemove)
                    .padding(horizontal = 6.dp, vertical = 4.dp),
            )
        }
    }
}

private fun rootLabel(path: String): String = path.substringAfterLast('/').ifBlank { path }

@Composable
private fun ChangesContent(
    state: FilesUiState,
    bottomOverlayPadding: Dp,
    onRetry: () -> Unit,
    onOpen: (ChangedFileDto) -> Unit,
    onOpenRepo: (String) -> Unit,
) {
    when (state) {
        is FilesUiState.Loading -> ScrollableHint {
            CircularProgressIndicator()
        }
        is FilesUiState.Error -> ScrollableHint { FilesErrorContent(state.message, onRetry) }
        is FilesUiState.Content -> when {
            !state.isGitRepo && state.repos.isNotEmpty() -> RepoList(
                state.repos,
                onOpenRepo,
                bottomOverlayPadding,
            )
            !state.isGitRepo -> ScrollableHint {
                EmptyHint(
                    title = "此目录不是 Git 仓库",
                    body = "它下面的仓库会列在这里；想看别的目录请点上方「+ 目录」。",
                )
            }
            state.files.isEmpty() -> ScrollableHint {
                EmptyHint(
                    title = "当前没有未提交的改动",
                    body = "Agent 修改文件后会出现在这里。",
                )
            }
            else -> LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = androidx.compose.foundation.layout.PaddingValues(
                    start = 20.dp,
                    top = 8.dp,
                    end = 20.dp,
                    bottom = 12.dp + bottomOverlayPadding,
                ),
                verticalArrangement = Arrangement.spacedBy(0.dp),
            ) {
                items(state.files, key = { it.path }) { file ->
                    ChangeRow(file = file, onClick = { onOpen(file) })
                }
            }
        }
    }
}

/**
 * 把不能自己滚动的空态/错误态/加载态放进一个占满视口的滚动容器。
 *
 * 下拉刷新靠 nested scroll 拿手势，而手势只能由**可滚动节点**派发——直接放一个
 * `Box`/`Column` 的话，列表为空时根本拉不动。用 LazyColumn 的单 item 而不是
 * `verticalScroll`：`fillParentMaxSize` 给出**有界**高度，内容才能垂直居中
 * （`verticalScroll` 会用无限高度测量子项，居中会失效）。
 */
@Composable
private fun ScrollableHint(content: @Composable () -> Unit) {
    LazyColumn(modifier = Modifier.fillMaxSize()) {
        item {
            Box(Modifier.fillParentMaxSize(), contentAlignment = Alignment.Center) {
                content()
            }
        }
    }
}

@Composable
private fun RepoList(repos: List<String>, onOpenRepo: (String) -> Unit, bottomOverlayPadding: Dp) {
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = androidx.compose.foundation.layout.PaddingValues(
            start = 20.dp,
            top = 8.dp,
            end = 20.dp,
            bottom = 12.dp + bottomOverlayPadding,
        ),
        verticalArrangement = Arrangement.spacedBy(0.dp),
    ) {
        item {
            Text(
                "此目录不是 Git 仓库，下面是它子目录里的仓库",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(vertical = 8.dp),
            )
        }
        items(repos, key = { it }) { repo ->
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { onOpenRepo(repo) }
                    .padding(vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(
                    imageVector = Icons.Rounded.Folder,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.size(22.dp),
                )
                Spacer(modifier = Modifier.width(12.dp))
                Text(
                    repo.substringAfterLast('/'),
                    style = MaterialTheme.typography.bodyMedium,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                Text(
                    "Git 仓库",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Spacer(modifier = Modifier.width(4.dp))
                Icon(
                    imageVector = Icons.Rounded.ChevronRight,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.size(18.dp),
                )
            }
        }
    }
}

@Composable
private fun EmptyHint(title: String, body: String) {
    Column(
        modifier = Modifier.fillMaxSize().padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Text(title, style = MaterialTheme.typography.titleMedium)
        Spacer(modifier = Modifier.height(8.dp))
        Text(
            body,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
private fun ChangeRow(file: ChangedFileDto, onClick: () -> Unit) {
    val stats = when {
        file.binary -> "二进制"
        file.additions != null || file.deletions != null -> buildString {
            file.additions?.let { append("+$it") }
            if (file.additions != null && file.deletions != null) append(" ")
            file.deletions?.let { append("-$it") }
        }
        else -> null
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(enabled = !file.isDirectory, onClick = onClick)
            .padding(vertical = 10.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            // 文件名单独一行：路径单行显示时省略号会吃掉末尾，而末尾恰恰是最该看的文件名。
            Text(
                fileName(file.path),
                style = MaterialTheme.typography.bodyMedium.copy(fontFamily = FontFamily.Monospace),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            Spacer(modifier = Modifier.width(6.dp))
            Text(
                statusLetter(file.status),
                style = MaterialTheme.typography.bodyMedium.copy(
                    fontFamily = FontFamily.Monospace,
                    fontWeight = FontWeight.SemiBold,
                ),
                color = statusColor(file.status),
            )
            if (file.staged) {
                Spacer(modifier = Modifier.width(6.dp))
                Text(
                    "已暂存",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.primary,
                )
            }
            stats?.let {
                Spacer(modifier = Modifier.width(8.dp))
                Text(
                    it,
                    style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                )
            }
        }
        val directory = directoryLabel(file.path)
        if (directory != null || file.isDirectory) {
            Text(
                if (file.isDirectory) "目录${directory?.let { " · $it" } ?: ""}" else directory.orEmpty(),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
private fun statusColor(status: String): Color = when (status) {
    "added" -> MaterialTheme.colorScheme.secondary
    "deleted", "conflicted" -> MaterialTheme.colorScheme.error
    "renamed" -> MaterialTheme.colorScheme.primary
    "untracked" -> MaterialTheme.colorScheme.onSurfaceVariant
    else -> MaterialTheme.colorScheme.tertiary
}

private fun statusLetter(status: String): String = when (status) {
    "added" -> "A"
    "deleted" -> "D"
    "renamed" -> "R"
    "untracked" -> "?"
    "conflicted" -> "U"
    else -> "M"
}

/**
 * 改动行的目录前缀：只保留最后 [segments] 级 —— 前面的层级各行都在重复、信息量低，
 * 层级更多时以 `…/` 开头。顶层文件返回 null（没有目录可显示）。
 */
private fun directoryLabel(path: String, segments: Int = 3): String? {
    val parts = path.substringBeforeLast('/', "").split('/').filter { it.isNotBlank() }
    if (parts.isEmpty()) return null
    val prefix = if (parts.size > segments) "…/" else ""
    return "$prefix${parts.takeLast(segments).joinToString("/")}/"
}
