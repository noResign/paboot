package com.noresign.paboot.ui.chat

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.noresign.paboot.ui.identity.clampPermissionMode
import com.noresign.paboot.ui.identity.permissionModeLabel
import com.noresign.paboot.ui.identity.permissionModeOptions
import com.noresign.paboot.viewmodel.chat.SessionConfigController

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SessionPermissionsSheet(
    state: SessionConfigController.PermissionsState,
    runtime: String?,
    bypassAllowed: Boolean,
    isDirectReadOnlyBot: Boolean,
    onUpdatePermissionMode: (String) -> Unit,
    onRevokeGrant: (String) -> Unit,
    onRevokeAllGrants: () -> Unit,
    onDismiss: () -> Unit,
) {
    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(20.dp),
        ) {
            Text("会话权限", style = MaterialTheme.typography.titleLarge)
            Spacer(modifier = Modifier.height(12.dp))
            when (state) {
                is SessionConfigController.PermissionsState.Loading -> CircularProgressIndicator()
                is SessionConfigController.PermissionsState.Error -> {
                    Text(state.message, color = MaterialTheme.colorScheme.error)
                    TextButton(onClick = onDismiss) { Text("关闭") }
                }
                is SessionConfigController.PermissionsState.Ready -> {
                    val effectiveMode = if (isDirectReadOnlyBot) {
                        "readOnly"
                    } else {
                        clampPermissionMode(state.mode, bypassAllowed)
                    }
                    permissionModeOptions(runtime, bypassAllowed).forEach { (mode, desc) ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable(enabled = !isDirectReadOnlyBot) {
                                    onUpdatePermissionMode(mode)
                                }
                                .padding(vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            RadioButton(
                                selected = effectiveMode == mode,
                                enabled = !isDirectReadOnlyBot,
                                onClick = {
                                    if (!isDirectReadOnlyBot) {
                                        onUpdatePermissionMode(mode)
                                    }
                                },
                            )
                            Spacer(modifier = Modifier.width(8.dp))
                            Column(modifier = Modifier.weight(1f)) {
                                Text(permissionModeLabel(mode), style = MaterialTheme.typography.bodyMedium)
                                Text(
                                    desc,
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }
                    if (isDirectReadOnlyBot) {
                        Spacer(modifier = Modifier.height(6.dp))
                        Text(
                            "该 Bot 在 Bot 管理页设为只读，会话权限已锁定为 Read-only；如需修改文件或执行写命令，请前往「设置 → Bots」切换为可写。",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    Spacer(modifier = Modifier.height(16.dp))
                    Text("已授权工具", style = MaterialTheme.typography.titleSmall)
                    if (state.grants.isEmpty()) {
                        Text(
                            "暂无",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    } else {
                        state.grants.forEach { grant ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(vertical = 4.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(toolLabel(grant.toolName), modifier = Modifier.weight(1f))
                                TextButton(onClick = { onRevokeGrant(grant.toolName) }) {
                                    Text("撤销")
                                }
                            }
                        }
                        TextButton(onClick = onRevokeAllGrants) { Text("全部撤销") }
                    }
                    Text(
                        "权限模式只对后续 Run 生效。撤销授权会重新询问后续请求，但不会撤回已批准的操作；Codex 权限扩展可持续到当前轮结束，需要立即收回时请停止运行。",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
    }
}
