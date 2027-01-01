package com.noresign.paboot.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import com.noresign.paboot.ui.identity.permissionModeLabel
import com.noresign.paboot.ui.identity.permissionModeOptions
import com.noresign.paboot.data.NewSessionConfig
import com.noresign.paboot.viewmodel.NewSessionUiState
import com.noresign.paboot.viewmodel.NewSessionViewModel

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun NewSessionSheet(
    onDismiss: () -> Unit,
    onCreate: (NewSessionConfig) -> Unit,
    viewModel: NewSessionViewModel = hiltViewModel(),
) {
    val uiState by viewModel.uiState.collectAsStateWithLifecycle()
    val selectedAgent by viewModel.selectedAgent.collectAsStateWithLifecycle()
    val selectedWorkspaceId by viewModel.selectedWorkspaceId.collectAsStateWithLifecycle()
    val permissionMode by viewModel.permissionMode.collectAsStateWithLifecycle()

    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(bottom = 24.dp),
        ) {
            LazyColumn(
                // fill = false：内容不足时按内容高度收起，主按钮紧贴其下方；
                // 内容超出时占满剩余高度并内部滚动，主按钮始终留在可见区。
                modifier = Modifier
                    .weight(1f, fill = false)
                    .padding(horizontal = 20.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                item { Text("新建会话", style = MaterialTheme.typography.titleLarge) }

                when (val state = uiState) {
                    is NewSessionUiState.Loading -> {
                        item {
                            CircularProgressIndicator(modifier = Modifier.align(Alignment.CenterHorizontally))
                        }
                    }
                    is NewSessionUiState.Error -> {
                        item {
                            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Text(state.message, color = MaterialTheme.colorScheme.error)
                                OutlinedButton(onClick = viewModel::load) { Text("重试") }
                            }
                        }
                    }
                    is NewSessionUiState.Ready -> {
                        // 会话归属的工作区由「工作区管理」里的当前选择决定，此处只读展示。
                        item {
                            val workspace = state.workspaces.find { it.id == selectedWorkspaceId }
                            val workspaceLabel = workspaceDisplayName(workspace)
                            Text(
                                text = "工作区：${workspaceLabel ?: "-"}",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            workspaceVisiblePath(workspace)?.let { path ->
                                Text(
                                    text = "主目录：$path。其他目录会自动作为附加目录。",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }

                        item { Text("Agent", style = MaterialTheme.typography.labelLarge) }
                        if (state.agents.isEmpty()) {
                            item {
                                Text(
                                    "本机没有可用的 Agent，请先在电脑上安装并登录。",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        } else {
                            items(state.agents, key = { it.id }) { agent ->
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable { viewModel.selectAgent(agent.id) }
                                        .padding(vertical = 4.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    RadioButton(
                                        selected = selectedAgent == agent.id,
                                        onClick = { viewModel.selectAgent(agent.id) },
                                    )
                                    Spacer(modifier = Modifier.width(8.dp))
                                    Text(
                                        agent.name.ifBlank { agent.id },
                                        style = MaterialTheme.typography.bodyMedium,
                                    )
                                }
                            }
                        }

                        item { Text("模型与推理强度使用电脑端 Agent 默认配置", style = MaterialTheme.typography.bodySmall) }
                        item { Text("权限模式", style = MaterialTheme.typography.labelLarge) }
                        items(permissionModeOptions(selectedAgent, state.bypassAllowed)) { (value, desc) ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable { viewModel.selectPermissionMode(value) }
                                    .padding(vertical = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                RadioButton(
                                    selected = permissionMode == value,
                                    onClick = { viewModel.selectPermissionMode(value) },
                                )
                                Spacer(modifier = Modifier.width(8.dp))
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(permissionModeLabel(value), style = MaterialTheme.typography.bodyMedium)
                                    Text(
                                        desc,
                                        style = MaterialTheme.typography.labelSmall,
                                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    )
                                }
                            }
                        }
                    }
                }
            }

            Button(
                onClick = {
                    onCreate(
                        NewSessionConfig(
                            runtime = selectedAgent,
                            workspaceId = selectedWorkspaceId,
                            permissionMode = permissionMode,
                        ),
                    )
                },
                enabled = selectedAgent != null,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 20.dp)
                    .padding(top = 16.dp),
            ) {
                Text("创建")
            }
        }
    }
}
