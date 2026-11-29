package com.noresign.paboot.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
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
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.viewmodel.compose.viewModel
import com.noresign.paboot.network.daemon.dto.TodoDto
import com.noresign.paboot.ui.component.PullToRefreshContainer
import com.noresign.paboot.viewmodel.TodosUiState
import com.noresign.paboot.viewmodel.TodosViewModel
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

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
    viewModel: TodosViewModel = viewModel(),
) {
    val uiState by viewModel.uiState.collectAsState()
    val workspaceNames by viewModel.workspaceNames.collectAsState()
    val message by viewModel.message.collectAsState()
    val refreshing by viewModel.refreshing.collectAsState()

    var statusFilter by remember { mutableStateOf("open") }
    var showCreate by remember { mutableStateOf(false) }
    var selectedId by remember { mutableStateOf<String?>(null) }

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
                FilterChip(selected = statusFilter == value, onClick = { statusFilter = value }, label = { Text(label) })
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
                                if (statusFilter == "done") "还没有已完成的待办" else "没有未完成的待办",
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
                                TodoCard(
                                    todo = todo,
                                    workspaceName = todo.workspaceId?.let { workspaceNames[it] ?: "已删除工作区" } ?: "个人",
                                    onOpen = { selectedId = todo.id },
                                    onToggle = { viewModel.setStatus(todo, todo.status != "done") },
                                )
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
            onToggle = { viewModel.setStatus(todo, todo.status != "done") },
            onSetPriority = { priority ->
                viewModel.update(todo.id, buildJsonObject { put("priority", priority) })
            },
            onSaveTags = { tags ->
                viewModel.update(
                    todo.id,
                    buildJsonObject { putJsonArray("tags") { tags.forEach { add(it) } } },
                )
            },
            onAddSubtask = { title -> viewModel.addSubtask(todo.id, title) },
            onToggleSubtask = { subtaskId, done -> viewModel.toggleSubtask(todo.id, subtaskId, done) },
            onDeleteSubtask = { subtaskId -> viewModel.deleteSubtask(todo.id, subtaskId) },
            onDelete = {
                viewModel.delete(todo.id)
                selectedId = null
            },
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
    onToggle: () -> Unit,
    onSetPriority: (String) -> Unit,
    onSaveTags: (List<String>) -> Unit,
    onAddSubtask: (String) -> Unit,
    onToggleSubtask: (String, Boolean) -> Unit,
    onDeleteSubtask: (String) -> Unit,
    onDelete: () -> Unit,
) {
    var tagText by remember(todo.id) { mutableStateOf(todo.tags.joinToString(", ")) }
    var newSubtask by remember(todo.id) { mutableStateOf("") }

    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp).padding(bottom = 28.dp),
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
                onValueChange = { tagText = it },
                label = { Text("标签（逗号分隔）") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            TextButton(
                onClick = {
                    onSaveTags(tagText.split(',').map { it.trim() }.filter { it.isNotEmpty() })
                },
            ) { Text("保存标签") }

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

            HorizontalDivider()
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Button(onClick = onToggle) {
                    Text(if (todo.status == "done") "标为未完成" else "标记完成")
                }
                OutlinedButton(onClick = onDelete) { Text("删除") }
            }
        }
    }
}
