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
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Bolt
import androidx.compose.material.icons.rounded.Delete
import androidx.compose.material.icons.rounded.Edit
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.noresign.paboot.network.daemon.dto.QuickPromptDto

/** 短语在胶囊上的展示标题：优先用自定义 label，否则截取正文首行。 */
fun quickPromptTitle(prompt: QuickPromptDto): String {
    val label = prompt.label.trim()
    if (label.isNotEmpty()) return label
    val firstLine = prompt.content.trim().lineSequence().firstOrNull().orEmpty().trim()
    return if (firstLine.length > 18) firstLine.take(18) + "…" else firstLine
}

/** 输入框上方横向可滑动的快捷输入胶囊条。 */
@Composable
fun QuickPromptBar(
    prompts: List<QuickPromptDto>,
    onPick: (QuickPromptDto) -> Unit,
    onManage: () -> Unit,
    modifier: Modifier = Modifier,
) {
    LazyRow(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        items(prompts, key = { it.id }) { prompt ->
            Surface(
                modifier = Modifier
                    .clip(RoundedCornerShape(999.dp))
                    .clickable { onPick(prompt) },
                shape = RoundedCornerShape(999.dp),
                color = MaterialTheme.colorScheme.surface,
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Bolt,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.size(14.dp),
                    )
                    Text(
                        text = quickPromptTitle(prompt),
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
        item(key = "add-quick-prompt") {
            Surface(
                modifier = Modifier
                    .clip(RoundedCornerShape(999.dp))
                    .clickable(onClick = onManage),
                shape = RoundedCornerShape(999.dp),
                color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f),
                border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.7f)),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Add,
                        contentDescription = "管理快捷输入",
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.size(14.dp),
                    )
                    if (prompts.isEmpty()) {
                        Text(
                            text = "添加快捷输入",
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
    }
}

/** 管理当前会话 / Bot 快捷输入的 BottomSheet（增删改 + 控制输入框上方显隐）。 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun QuickPromptsSheet(
    scopeDescription: String,
    prompts: List<QuickPromptDto>,
    barVisible: Boolean,
    saving: Boolean,
    error: String?,
    onToggleBarVisible: (Boolean) -> Unit,
    onPick: (QuickPromptDto) -> Unit,
    onCreate: (label: String, content: String, onSuccess: () -> Unit) -> Unit,
    onUpdate: (id: String, label: String, content: String, onSuccess: () -> Unit) -> Unit,
    onDelete: (id: String) -> Unit,
    onClearError: () -> Unit,
    onDismiss: () -> Unit,
) {
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var editingId by remember { mutableStateOf<String?>(null) }
    var label by remember { mutableStateOf("") }
    var content by remember { mutableStateOf("") }

    fun resetEditor() {
        editingId = null
        label = ""
        content = ""
        onClearError()
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 20.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text("快捷输入", style = MaterialTheme.typography.titleLarge)
                Text(
                    text = scopeDescription,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("在输入框上方显示", style = MaterialTheme.typography.bodyMedium)
                    Text(
                        text = "点击胶囊直接填入输入框，不自动发送",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Switch(checked = barVisible, onCheckedChange = onToggleBarVisible)
            }

            HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f))

            if (prompts.isNotEmpty()) {
                LazyColumn(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(max = 220.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    items(prompts, key = { it.id }) { prompt ->
                        Surface(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(10.dp))
                                .clickable {
                                    onPick(prompt)
                                    onDismiss()
                                },
                            shape = RoundedCornerShape(10.dp),
                            color = MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.35f),
                            border = BorderStroke(
                                1.dp,
                                MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f),
                            ),
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(start = 12.dp, top = 8.dp, bottom = 8.dp, end = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = quickPromptTitle(prompt),
                                        style = MaterialTheme.typography.labelLarge,
                                        color = MaterialTheme.colorScheme.onSurface,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    Text(
                                        text = prompt.content,
                                        style = MaterialTheme.typography.bodySmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        maxLines = 2,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                                IconButton(
                                    onClick = {
                                        editingId = prompt.id
                                        label = prompt.label
                                        content = prompt.content
                                        onClearError()
                                    },
                                    enabled = !saving,
                                ) {
                                    Icon(
                                        Icons.Rounded.Edit,
                                        contentDescription = "编辑",
                                        modifier = Modifier.size(18.dp),
                                    )
                                }
                                IconButton(
                                    onClick = {
                                        if (editingId == prompt.id) resetEditor()
                                        onDelete(prompt.id)
                                    },
                                    enabled = !saving,
                                ) {
                                    Icon(
                                        Icons.Rounded.Delete,
                                        contentDescription = "删除",
                                        tint = MaterialTheme.colorScheme.error,
                                        modifier = Modifier.size(18.dp),
                                    )
                                }
                            }
                        }
                    }
                }
            }

            Text(
                text = if (editingId == null) "新增快捷输入" else "编辑快捷输入",
                style = MaterialTheme.typography.labelLarge,
            )

            OutlinedTextField(
                value = label,
                onValueChange = {
                    label = it
                    onClearError()
                },
                modifier = Modifier.fillMaxWidth(),
                label = { Text("短标题（可选）") },
                placeholder = { Text("例如：审阅改动") },
                singleLine = true,
                enabled = !saving,
            )

            OutlinedTextField(
                value = content,
                onValueChange = {
                    content = it
                    onClearError()
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 76.dp, max = 140.dp),
                label = { Text("填入内容") },
                placeholder = { Text("输入常用指令或提示词…") },
                enabled = !saving,
            )

            if (!error.isNullOrBlank()) {
                Text(
                    text = error,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                )
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp, Alignment.End),
            ) {
                if (editingId != null) {
                    OutlinedButton(enabled = !saving, onClick = ::resetEditor) { Text("取消编辑") }
                }
                Button(
                    enabled = content.isNotBlank() && !saving,
                    onClick = {
                        val id = editingId
                        if (id == null) {
                            onCreate(label, content) { resetEditor() }
                        } else {
                            onUpdate(id, label, content) { resetEditor() }
                        }
                    },
                ) {
                    Text(if (saving) "保存中…" else if (editingId == null) "添加" else "保存")
                }
            }
            Spacer(Modifier.height(4.dp))
        }
    }
}
