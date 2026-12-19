package com.noresign.paboot.ui.chat

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.ExpandLess
import androidx.compose.material.icons.rounded.ExpandMore
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.noresign.paboot.network.daemon.dto.SessionDto
import com.noresign.paboot.ui.identity.RuntimeIdentities

/** 把用户的补充说明与 Bot 结论拼成最终发往目标会话的正文。 */
fun buildForwardedPrompt(note: String, conclusion: String): String {
    val trimmedNote = note.trim()
    val trimmedBody = conclusion.trim()
    return when {
        trimmedNote.isEmpty() -> trimmedBody
        trimmedBody.isEmpty() -> trimmedNote
        else -> "$trimmedNote\n\n$trimmedBody"
    }
}

/** 转发 Bot 结论到另一个会话的 BottomSheet（支持补充说明、编辑结论、发送或发送并跳转）。 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ForwardMessageSheet(
    speakerName: String?,
    initialConclusion: String,
    targets: List<SessionDto>,
    loadingTargets: Boolean,
    submitting: Boolean,
    error: String?,
    onClearError: () -> Unit,
    onDismiss: () -> Unit,
    onSend: (target: SessionDto, note: String, conclusion: String, jump: Boolean) -> Unit,
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var query by remember { mutableStateOf("") }
    var selectedId by remember { mutableStateOf<String?>(null) }
    var note by remember { mutableStateOf("") }
    var conclusion by remember(initialConclusion) { mutableStateOf(initialConclusion) }
    var conclusionExpanded by remember { mutableStateOf(false) }

    val filtered = remember(targets, query) {
        val q = query.trim().lowercase()
        if (q.isEmpty()) {
            targets
        } else {
            targets.filter { s ->
                val title = (s.directAgentName ?: s.title ?: "未命名会话").lowercase()
                title.contains(q) || s.runtime.lowercase().contains(q)
            }
        }
    }

    LaunchedEffect(filtered) {
        if (selectedId == null || filtered.none { it.id == selectedId }) {
            selectedId = filtered.firstOrNull()?.id
        }
    }

    val selectedTarget = filtered.firstOrNull { it.id == selectedId }
    val canSubmit = selectedTarget != null &&
        buildForwardedPrompt(note, conclusion).isNotBlank() &&
        !submitting

    ModalBottomSheet(
        onDismissRequest = { if (!submitting) onDismiss() },
        sheetState = sheetState,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 20.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                text = "发送到其他会话",
                style = MaterialTheme.typography.titleLarge,
            )

            OutlinedTextField(
                value = query,
                onValueChange = { query = it },
                modifier = Modifier.fillMaxWidth(),
                placeholder = { Text("搜索会话标题或 Bot…") },
                leadingIcon = { Icon(Icons.Rounded.Search, contentDescription = null) },
                singleLine = true,
                enabled = !submitting,
            )

            if (loadingTargets && targets.isEmpty()) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = 20.dp),
                    horizontalArrangement = Arrangement.Center,
                ) {
                    CircularProgressIndicator(modifier = Modifier.size(22.dp), strokeWidth = 2.dp)
                }
            } else if (filtered.isEmpty()) {
                Text(
                    text = if (targets.isEmpty()) "当前工作区没有其他可转发的会话" else "没有匹配的会话",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(vertical = 12.dp),
                )
            } else {
                LazyColumn(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(max = 200.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    items(filtered, key = { it.id }) { session ->
                        val selected = session.id == selectedId
                        val displayTitle = session.directAgentName?.takeIf { it.isNotBlank() }
                            ?: session.title?.takeIf { it.isNotBlank() }
                            ?: "未命名会话"
                        val runtimeLabel = RuntimeIdentities.of(session.runtime).displayName
                        Surface(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(10.dp))
                                .clickable(enabled = !submitting) {
                                    selectedId = session.id
                                    onClearError()
                                },
                            shape = RoundedCornerShape(10.dp),
                            color = if (selected) {
                                MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.45f)
                            } else {
                                MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.35f)
                            },
                            border = BorderStroke(
                                width = 1.dp,
                                color = if (selected) {
                                    MaterialTheme.colorScheme.primary
                                } else {
                                    MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f)
                                },
                            ),
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 12.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Text(
                                    text = displayTitle,
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = MaterialTheme.colorScheme.onSurface,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f),
                                )
                                Text(
                                    text = if (session.directAgentId != null) "1:1" else runtimeLabel,
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                                if (selected) {
                                    Icon(
                                        imageVector = Icons.Rounded.Check,
                                        contentDescription = "已选中",
                                        tint = MaterialTheme.colorScheme.primary,
                                        modifier = Modifier.size(16.dp),
                                    )
                                }
                            }
                        }
                    }
                }
            }

            OutlinedTextField(
                value = note,
                onValueChange = {
                    note = it
                    onClearError()
                },
                modifier = Modifier.fillMaxWidth(),
                label = { Text("补充说明（可选）") },
                placeholder = { Text("例如：是否存在这些问题：") },
                maxLines = 3,
                enabled = !submitting,
            )

            Surface(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .clickable { conclusionExpanded = !conclusionExpanded },
                shape = RoundedCornerShape(10.dp),
                color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.35f),
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f)),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 9.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    val headerText = if (!speakerName.isNullOrBlank()) {
                        "来自「$speakerName」的结论 · ${conclusion.length} 字"
                    } else {
                        "待转发结论 · ${conclusion.length} 字"
                    }
                    Text(
                        text = headerText,
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Icon(
                        imageVector = if (conclusionExpanded) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore,
                        contentDescription = if (conclusionExpanded) "收起结论" else "展开编辑",
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.size(18.dp),
                    )
                }
            }

            if (conclusionExpanded) {
                OutlinedTextField(
                    value = conclusion,
                    onValueChange = {
                        conclusion = it
                        onClearError()
                    },
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 96.dp, max = 180.dp),
                    enabled = !submitting,
                )
            }

            if (!error.isNullOrBlank()) {
                Text(
                    text = error,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                )
            }

            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f))

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp, Alignment.End),
            ) {
                OutlinedButton(
                    enabled = canSubmit,
                    onClick = {
                        selectedTarget?.let { onSend(it, note, conclusion, false) }
                    },
                ) {
                    Text(if (submitting) "发送中…" else "发送")
                }
                Button(
                    enabled = canSubmit,
                    onClick = {
                        selectedTarget?.let { onSend(it, note, conclusion, true) }
                    },
                ) {
                    Text(if (submitting) "发送中…" else "发送并跳转")
                }
            }
            Spacer(Modifier.height(4.dp))
        }
    }
}
