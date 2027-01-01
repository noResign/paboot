package com.noresign.paboot.ui.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.dp
import com.noresign.paboot.network.daemon.dto.AgentProfileDto
import com.noresign.paboot.network.daemon.dto.RoomCapacityDto
import com.noresign.paboot.network.daemon.dto.SessionAgentDto
import com.noresign.paboot.ui.identity.agentColor

/**
 * 「助手」tab 的内容（不是 sheet）。
 *
 * 群聊里这是一等公民：用户要知道房间里有谁、谁现在能用。放在 tab 里而不是
 * 弹层里，是因为它需要能停留（切回来还在），并且和对话平级。
 */
@Composable
internal fun AssistantTabContent(
    agents: List<SessionAgentDto>,
    workspaceAgents: List<AgentProfileDto>,
    onResetContext: (String) -> Unit,
    onAddAgent: (String) -> Unit,
    onRemoveAgent: (String) -> Unit,
    capacity: RoomCapacityDto? = null,
    modifier: Modifier = Modifier,
) {
    // 满员时只读地拒绝添加：让按钮可见但按下没反应，比先让用户点了再报错好。
    val roomFull = capacity != null && capacity.max > 0 && capacity.used >= capacity.max
    // 清空会不可恢复地删掉 runtime 侧的会话记录，必须先确认，文案与 Desktop / iOS 一致。
    var confirmReset by remember { mutableStateOf<SessionAgentDto?>(null) }
    confirmReset?.let { target ->
        AlertDialog(
            onDismissRequest = { confirmReset = null },
            title = { Text("清空「${target.name}」的上下文？") },
            text = {
                Text(
                    "它的历史记录会保留，但下一次发言会从新的上下文开始，相当于新开一段对话。\n\n" +
                        "runtime 侧的会话记录（例如 Claude 的 transcript、Codex 的 thread）会同时删除，无法恢复。\n\n" +
                        "这不会清掉 runtime 自己保存的记忆（例如 Claude 的项目记忆）—— 那部分不归 paboot 管。",
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmReset = null
                        onResetContext(target.id)
                    },
                ) { Text("清空上下文", color = MaterialTheme.colorScheme.error) }
            },
            dismissButton = {
                TextButton(onClick = { confirmReset = null }) { Text("取消") }
            },
        )
    }
    LazyColumn(modifier = modifier.padding(horizontal = 16.dp)) {
        item {
            Text(
                if (capacity != null) "${agents.size}/${capacity.max} 个 Bot" else "${agents.size} 个 Bot",
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(vertical = 12.dp),
            )
        }
        items(agents, key = { it.id }) { agent ->
            Column(Modifier.fillMaxWidth().padding(vertical = 8.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(
                        Modifier
                            .size(10.dp)
                            .clip(CircleShape)
                            .background(
                                if (agent.available) agentColor(agent.id) else MaterialTheme.colorScheme.outline,
                            ),
                    )
                    Spacer(Modifier.width(10.dp))
                    Column(Modifier.weight(1f)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(agent.name, style = MaterialTheme.typography.bodyLarge)
                            if (agent.heavy) {
                                Spacer(Modifier.width(6.dp))
                                Text(
                                    "外部 CLI",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.primary,
                                )
                            }
                        }
                        Text(
                            // 不可用要说清原因，否则用户只会看到「它不说话」。
                            if (!agent.available) {
                                if (agent.enabled) "当前离线" else "已停用"
                            } else {
                                agent.summary.ifBlank { agent.backend }
                            },
                            style = MaterialTheme.typography.bodySmall,
                            color = if (agent.available) {
                                MaterialTheme.colorScheme.onSurfaceVariant
                            } else {
                                MaterialTheme.colorScheme.error
                            },
                        )
                    }
                }
                Row(Modifier.padding(start = 20.dp)) {
                    if (agent.hasContext) {
                        TextButton(onClick = { confirmReset = agent }) { Text("清空上下文") }
                    }
                    TextButton(onClick = { onRemoveAgent(agent.id) }) { Text("移出") }
                }
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
            }
        }
        val addable = workspaceAgents.filter { candidate -> agents.none { it.id == candidate.id } }
        if (addable.isNotEmpty()) {
            item {
                if (roomFull) {
                    Text(
                        "房间已满（${capacity?.max ?: 0} 个 Bot），先移出一个再加入",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(vertical = 12.dp),
                    )
                } else {
                    Text(
                        "可添加：${addable.joinToString("、") { it.name }}",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(vertical = 12.dp),
                    )
                }
                addable.forEach { candidate ->
                    TextButton(
                        onClick = { onAddAgent(candidate.id) },
                        enabled = candidate.available && !roomFull,
                    ) { Text("添加 ${candidate.name}") }
                }
            }
        }
    }
}
