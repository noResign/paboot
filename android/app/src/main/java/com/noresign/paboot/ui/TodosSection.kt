package com.noresign.paboot.ui

import androidx.compose.animation.core.animate
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.hilt.navigation.compose.hiltViewModel
import com.noresign.paboot.network.daemon.dto.TodoDto
import com.noresign.paboot.ui.component.PullToRefreshContainer
import com.noresign.paboot.viewmodel.TodosUiState
import com.noresign.paboot.viewmodel.TodosViewModel
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.coroutines.delay
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.roundToInt

private val PRIORITY_ORDER = listOf("none", "low", "medium", "high")
private val PRIORITY_LABELS = mapOf("none" to "无", "low" to "低", "medium" to "中", "high" to "高")

private fun priorityLabel(value: String): String = PRIORITY_LABELS[value] ?: "无"

private fun dueLabel(ms: Long): String =
    SimpleDateFormat("MM-dd HH:mm", Locale.getDefault()).format(Date(ms))

private fun isOverdue(todo: TodoDto): Boolean {
    // Cross-module DTO properties can't be smart-cast; bind to a local first.
    val due = todo.dueAt ?: return false
    return todo.status == "open" && due < System.currentTimeMillis()
}

/**
 * The 待办 half of the 任务 tab: the user's single global todo list. Scheduled
 * tasks live beside it (`TasksScreen`), both reachable from the same tab.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TodosSection(
    bottomOverlayPadding: Dp = 0.dp,
    modifier: Modifier = Modifier,
    viewModel: TodosViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val workspaceNames by viewModel.workspaceNames.collectAsStateWithLifecycle()
    val message by viewModel.message.collectAsStateWithLifecycle()
    val refreshing by viewModel.refreshing.collectAsStateWithLifecycle()
    val statusFilter by viewModel.statusFilter.collectAsStateWithLifecycle()

    var showCreate by remember { mutableStateOf(false) }
    var selectedId by remember { mutableStateOf<String?>(null) }
    // 同时只允许一张卡滑开；列表一滚就收起，免得半开的卡片跟着跑。
    var openedId by remember { mutableStateOf<String?>(null) }
    val listState = rememberLazyListState()
    LaunchedEffect(listState.isScrollInProgress) {
        if (listState.isScrollInProgress) openedId = null
    }

    LifecycleResumeEffect(Unit) {
        viewModel.refreshSilently()
        onPauseOrDispose { }
    }

    // Derived from state each recomposition so the detail sheet reflects edits
    // (a captured snapshot would go stale after priority/tag/subtask changes).
    val todos = (uiState as? TodosUiState.Content)?.todos ?: emptyList()
    val visible = todos.filter { statusFilter == "all" || it.status == statusFilter }

    Column(modifier = modifier.fillMaxSize()) {
        message?.let { text ->
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                Spacer(Modifier.weight(1f))
                TextButton(onClick = viewModel::consumeMessage) { Text("知道了") }
            }
        }

        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            listOf("all" to "全部", "open" to "未完成", "done" to "已完成").forEach { (value, label) ->
                FilterChip(selected = statusFilter == value, onClick = { viewModel.setStatusFilter(value) }, label = { Text(label) })
            }
            Spacer(Modifier.weight(1f))
            TextButton(onClick = { showCreate = true }) {
                Icon(Icons.Rounded.Add, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(4.dp))
                Text("新建")
            }
        }

        PullToRefreshContainer(
            isRefreshing = refreshing,
            onRefresh = viewModel::pullRefresh,
            modifier = Modifier.fillMaxSize(),
        ) {
            when (val state = uiState) {
                is TodosUiState.Loading -> CircularProgressIndicator(modifier = Modifier.align(Alignment.Center))
                is TodosUiState.Error -> Column(
                    modifier = Modifier.align(Alignment.Center),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(16.dp),
                ) {
                    Text(state.message, style = MaterialTheme.typography.bodyMedium)
                    OutlinedButton(onClick = viewModel::refresh) { Text("重试") }
                }
                is TodosUiState.Content -> {
                    if (visible.isEmpty()) {
                        Column(
                            modifier = Modifier.align(Alignment.Center),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Text(
                                when (statusFilter) {
                                    "done" -> "还没有已完成的待办"
                                    "open" -> "没有未完成的待办"
                                    else -> "还没有待办"
                                },
                                style = MaterialTheme.typography.titleMedium,
                            )
                            Text(
                                "点右上角「新建」添加，或让 agent 通过 paboot_todos 工具创建。",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                    } else {
                        LazyColumn(
                            state = listState,
                            modifier = Modifier.fillMaxSize(),
                            contentPadding = androidx.compose.foundation.layout.PaddingValues(
                                start = 16.dp,
                                end = 16.dp,
                                top = 8.dp,
                                bottom = bottomOverlayPadding + 88.dp,
                            ),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            items(visible, key = { it.id }) { todo ->
                                val revealed = openedId == todo.id
                                SwipeRevealCard(
                                    revealed = revealed,
                                    onRevealChange = { openedId = if (it) todo.id else null },
                                    onDelete = {
                                        openedId = null
                                        viewModel.delete(todo.id)
                                    },
                                ) {
                                    TodoCard(
                                        todo = todo,
                                        workspaceName = todo.workspaceId?.let { workspaceNames[it] ?: "已删除工作区" }
                                            ?: "个人",
                                        // 滑开时点卡片是「收起」，不是进详情。
                                        onOpen = { if (revealed) openedId = null else selectedId = todo.id },
                                        onToggle = { viewModel.setStatus(todo, todo.status != "done") },
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    val selected = visible.firstOrNull { it.id == selectedId }
    selected?.let { todo ->
        TodoDetailSheet(
            todo = todo,
            workspaceName = todo.workspaceId?.let { workspaceNames[it] ?: "已删除工作区" } ?: "个人",
            onDismiss = { selectedId = null },
            onSetPriority = { priority ->
                viewModel.update(todo.id, buildJsonObject { put("priority", priority) })
            },
            onSaveTags = { tags, onResult ->
                viewModel.update(
                    todo.id,
                    buildJsonObject { putJsonArray("tags") { tags.forEach { add(it) } } },
                    onResult,
                )
            },
            onAddSubtask = { title -> viewModel.addSubtask(todo.id, title) },
            onToggleSubtask = { subtaskId, done -> viewModel.toggleSubtask(todo.id, subtaskId, done) },
            onDeleteSubtask = { subtaskId -> viewModel.deleteSubtask(todo.id, subtaskId) },
        )
    }

    if (showCreate) {
        AddTodoDialog(
            onDismiss = { showCreate = false },
            onCreate = { title, priority ->
                viewModel.create(title, priority)
                showCreate = false
            },
        )
    }
}

@Composable
private fun TodoCard(
    todo: TodoDto,
    workspaceName: String,
    onOpen: () -> Unit,
    onToggle: () -> Unit,
) {
    val done = todo.status == "done"
    Card(
        modifier = Modifier.fillMaxWidth().clickable(onClick = onOpen),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
    ) {
        Row(modifier = Modifier.padding(12.dp), verticalAlignment = Alignment.Top) {
            IconButton(onClick = onToggle, modifier = Modifier.size(28.dp)) {
                if (done) {
                    Icon(Icons.Rounded.Check, contentDescription = "标为未完成", tint = MaterialTheme.colorScheme.primary)
                } else {
                    Icon(
                        Icons.Rounded.Check,
                        contentDescription = "标为完成",
                        tint = MaterialTheme.colorScheme.outlineVariant,
                    )
                }
            }
            Spacer(Modifier.width(4.dp))
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(
                    todo.title,
                    style = MaterialTheme.typography.titleSmall,
                    textDecoration = if (done) TextDecoration.LineThrough else null,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (todo.priority != "none") {
                        Text(
                            "优先级${priorityLabel(todo.priority)}",
                            style = MaterialTheme.typography.labelSmall,
                            color = if (todo.priority == "high") {
                                MaterialTheme.colorScheme.error
                            } else {
                                MaterialTheme.colorScheme.onSurfaceVariant
                            },
                        )
                    }
                    todo.dueAt?.let {
                        Text(
                            dueLabel(it),
                            style = MaterialTheme.typography.labelSmall,
                            color = if (isOverdue(todo)) {
                                MaterialTheme.colorScheme.error
                            } else {
                                MaterialTheme.colorScheme.onSurfaceVariant
                            },
                        )
                    }
                    if (todo.subtasks.isNotEmpty()) {
                        Text(
                            "${todo.subtasks.count { it.done }}/${todo.subtasks.size}",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                if (todo.tags.isNotEmpty()) {
                    Text(
                        todo.tags.joinToString(" ") { "#$it" },
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.primary,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Text(
                    "${if (todo.source == "ai") "AI" else "我"} · $workspaceName",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

/**
 * 左滑卡片露出「删除」并**停在滑开位置**，再点露出的按钮才删除；点卡片本身收起。
 * 同一时刻只允许一张滑开、列表滚动时收起，由调用方持有的 [revealed] 决定。
 *
 * 没用 M3 的 `SwipeToDismissBox`：那个松手即触发动作、停不在中间，而这里要的是「滑开 → 再点」。
 */
@Composable
private fun SwipeRevealCard(
    revealed: Boolean,
    onRevealChange: (Boolean) -> Unit,
    onDelete: () -> Unit,
    content: @Composable () -> Unit,
) {
    val actionWidth = 88.dp
    val actionPx = with(LocalDensity.current) { actionWidth.toPx() }
    var offsetX by remember { mutableFloatStateOf(0f) }
    // 每次拖拽结束 +1：即使滑开状态没变（滑一点点又放开），也要补间回锚点。
    var settle by remember { mutableIntStateOf(0) }

    LaunchedEffect(revealed, settle, actionPx) {
        animate(
            initialValue = offsetX,
            targetValue = if (revealed) -actionPx else 0f,
            animationSpec = tween(180),
        ) { value, _ -> offsetX = value }
    }

    Box {
        // 底下的删除动作：卡片被推开后露出来，形状跟着卡片（12dp 圆角）。
        Box(modifier = Modifier.matchParentSize(), contentAlignment = Alignment.CenterEnd) {
            Box(
                modifier = Modifier
                    .width(actionWidth)
                    .fillMaxHeight()
                    .clip(RoundedCornerShape(12.dp))
                    .background(MaterialTheme.colorScheme.error)
                    .clickable(onClick = onDelete),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    "删除",
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.onError,
                )
            }
        }
        Box(
            modifier = Modifier
                .offset { IntOffset(offsetX.roundToInt(), 0) }
                .draggable(
                    orientation = Orientation.Horizontal,
                    state = rememberDraggableState { delta ->
                        offsetX = (offsetX + delta).coerceIn(-actionPx, 0f)
                    },
                    onDragStopped = { velocity ->
                        onRevealChange(offsetX < -actionPx / 2f || velocity < -800f)
                        settle += 1
                    },
                ),
        ) { content() }
    }
}

/** 「添加待办」弹窗：标题 3 行输入 + 优先级。 */
@Composable
private fun AddTodoDialog(
    onDismiss: () -> Unit,
    onCreate: (title: String, priority: String) -> Unit,
) {
    var title by remember { mutableStateOf("") }
    var priority by remember { mutableStateOf("none") }
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("添加待办") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                OutlinedTextField(
                    value = title,
                    onValueChange = { title = it },
                    placeholder = { Text("要做什么？") },
                    minLines = 3,
                    shape = RoundedCornerShape(10.dp),
                    colors = OutlinedTextFieldDefaults.colors(
                        unfocusedBorderColor = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.24f),
                        focusedBorderColor = MaterialTheme.colorScheme.primary,
                    ),
                    modifier = Modifier.fillMaxWidth(),
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    PRIORITY_ORDER.forEach { value ->
                        FilterChip(
                            selected = priority == value,
                            onClick = { priority = value },
                            label = { Text(priorityLabel(value)) },
                        )
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = { onCreate(title, priority) }, enabled = title.isNotBlank()) {
                Text("添加")
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("取消") }
        },
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TodoDetailSheet(
    todo: TodoDto,
    workspaceName: String,
    onDismiss: () -> Unit,
    onSetPriority: (String) -> Unit,
    onSaveTags: (List<String>, (Boolean) -> Unit) -> Unit,
    onAddSubtask: (String) -> Unit,
    onToggleSubtask: (String, Boolean) -> Unit,
    onDeleteSubtask: (String) -> Unit,
) {
    var tagText by remember(todo.id) { mutableStateOf(todo.tags.joinToString(", ")) }
    var newSubtask by remember(todo.id) { mutableStateOf("") }
    var tagSaved by remember(todo.id) { mutableStateOf(false) }
    val focusManager = LocalFocusManager.current

    // 「已保存」只停留一小会儿；再点保存会重新计时。
    LaunchedEffect(tagSaved) {
        if (tagSaved) {
            delay(1600)
            tagSaved = false
        }
    }

    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                // 点空白处收起输入法；按钮/输入框自己的点击不受影响。
                .pointerInput(Unit) { detectTapGestures { focusManager.clearFocus() } }
                .padding(horizontal = 20.dp)
                .padding(bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(todo.title, style = MaterialTheme.typography.titleMedium)

            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                PRIORITY_ORDER.forEach { value ->
                    FilterChip(
                        selected = todo.priority == value,
                        onClick = { onSetPriority(value) },
                        label = { Text(priorityLabel(value)) },
                    )
                }
            }

            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(
                    "${if (todo.source == "ai") "AI 创建" else "手动创建"} · $workspaceName",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                todo.dueAt?.let {
                    Text(
                        "截止 ${dueLabel(it)}",
                        style = MaterialTheme.typography.bodySmall,
                        color = if (isOverdue(todo)) {
                            MaterialTheme.colorScheme.error
                        } else {
                            MaterialTheme.colorScheme.onSurfaceVariant
                        },
                    )
                }
            }

            OutlinedTextField(
                value = tagText,
                onValueChange = {
                    tagText = it
                    tagSaved = false
                },
                label = { Text("标签（逗号分隔）") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            Row(verticalAlignment = Alignment.CenterVertically) {
                TextButton(
                    onClick = {
                        onSaveTags(
                            tagText.split(',').map { it.trim() }.filter { it.isNotEmpty() },
                        ) { saved ->
                            if (saved) {
                                focusManager.clearFocus()
                                tagSaved = true
                            }
                        }
                    },
                ) { Text("保存标签") }
                if (tagSaved) {
                    Spacer(Modifier.width(8.dp))
                    Text(
                        "已保存",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.primary,
                    )
                }
            }

            HorizontalDivider()

            Text("子任务", style = MaterialTheme.typography.titleSmall)
            todo.subtasks.forEach { subtask ->
                Row(verticalAlignment = Alignment.CenterVertically) {
                    IconButton(onClick = { onToggleSubtask(subtask.id, !subtask.done) }, modifier = Modifier.size(32.dp)) {
                        Icon(
                            Icons.Rounded.Check,
                            contentDescription = if (subtask.done) "标为未完成" else "标为完成",
                            tint = if (subtask.done) {
                                MaterialTheme.colorScheme.primary
                            } else {
                                MaterialTheme.colorScheme.outlineVariant
                            },
                        )
                    }
                    Text(
                        subtask.title,
                        modifier = Modifier.weight(1f),
                        style = MaterialTheme.typography.bodyMedium,
                        textDecoration = if (subtask.done) TextDecoration.LineThrough else null,
                    )
                    IconButton(onClick = { onDeleteSubtask(subtask.id) }, modifier = Modifier.size(32.dp)) {
                        Icon(Icons.Rounded.Close, contentDescription = "删除子任务")
                    }
                }
            }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(
                    value = newSubtask,
                    onValueChange = { newSubtask = it },
                    placeholder = { Text("添加子任务…") },
                    singleLine = true,
                    modifier = Modifier.weight(1f),
                )
                IconButton(
                    onClick = {
                        if (newSubtask.isNotBlank()) {
                            onAddSubtask(newSubtask)
                            newSubtask = ""
                        }
                    },
                ) { Icon(Icons.Rounded.Add, contentDescription = "添加子任务") }
            }
        }
    }
}
