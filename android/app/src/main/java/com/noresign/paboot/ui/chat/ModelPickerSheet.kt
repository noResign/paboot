package com.noresign.paboot.ui.chat

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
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
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.noresign.paboot.model.chat.runtimeQuotaBadge
import com.noresign.paboot.network.daemon.dto.ModelOptionDto
import com.noresign.paboot.network.daemon.dto.RuntimeQuotaDto

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ModelPickerSheet(
    models: List<ModelOptionDto>,
    modelsLoading: Boolean,
    modelsError: String?,
    sessionModel: String?,
    activeModelId: String?,
    activeModelOption: ModelOptionDto?,
    sessionModelParameters: Map<String, String>,
    hasMultipleProviders: Boolean,
    quota: RuntimeQuotaDto?,
    onRetry: () -> Unit,
    onSelectModel: (String?) -> Unit,
    onSelectModelAndParameter: (String?, String, String?) -> Unit,
    onDismiss: () -> Unit,
) {
    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(20.dp),
        ) {
            Text("模型", style = MaterialTheme.typography.titleLarge)
            Spacer(modifier = Modifier.height(4.dp))
            Text(
                "切换后从下一轮开始生效；正在运行的任务不受影响。",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            // 订阅额度：只有订阅套餐登录才有数值，API key 登录不占位。
            runtimeQuotaBadge(quota)?.let { badge ->
                Spacer(modifier = Modifier.height(6.dp))
                Text(
                    badge.text,
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.semantics {
                        contentDescription = badge.detail.replace('\n', ' ')
                    },
                )
            }
            Spacer(modifier = Modifier.height(12.dp))

            if (modelsLoading && models.isEmpty()) {
                CircularProgressIndicator()
            } else {
                modelsError?.let { message ->
                    Text(
                        message,
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.error,
                    )
                    TextButton(onClick = onRetry) { Text("重试") }
                }
                if (models.isEmpty()) {
                    Text(
                        "当前 Runtime 暂无可选模型",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                } else if (hasMultipleProviders) {
                    val grouped = linkedMapOf<String, MutableList<ModelOptionDto>>()
                    models.forEach { option ->
                        val key = option.providerLabel?.takeIf { it.isNotBlank() }
                            ?: option.id.substringBefore(':', "").takeIf { it.isNotEmpty() && option.id.contains(':') }
                            ?: "其他"
                        grouped.getOrPut(key) { mutableListOf() }.add(option)
                    }
                    grouped.entries.forEachIndexed { groupIndex, (providerName, groupModels) ->
                        if (groupIndex > 0) {
                            Spacer(modifier = Modifier.height(10.dp))
                        }
                        Text(
                            providerName,
                            style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.padding(vertical = 4.dp),
                        )
                        groupModels.forEach { option ->
                            ModelOptionRow(
                                option = option,
                                isSelected = activeModelId == option.id,
                                sessionModelParameters = sessionModelParameters,
                                onClick = { onSelectModel(option.id) },
                            )
                        }
                    }
                } else {
                    models.forEach { option ->
                        ModelOptionRow(
                            option = option,
                            isSelected = activeModelId == option.id,
                            sessionModelParameters = sessionModelParameters,
                            onClick = { onSelectModel(option.id) },
                        )
                    }
                }

                // 目录里声明的参数（例如 Thinking effort）。没有声明就不显示。
                activeModelOption?.parameters?.forEach { parameter ->
                    Spacer(modifier = Modifier.height(16.dp))
                    Text(
                        parameterLabel(parameter.id, parameter.label),
                        style = MaterialTheme.typography.labelLarge,
                    )
                    val current = sessionModelParameters[parameter.id] ?: parameter.defaultId
                    parameter.values.forEach { value ->
                        SelectionRadioRow(
                            label = value.label.ifBlank { value.id },
                            description = null,
                            selected = current == value.id,
                            onClick = {
                                onSelectModelAndParameter(
                                    activeModelOption.id,
                                    parameter.id,
                                    value.id,
                                )
                            },
                        )
                    }
                }

                Spacer(modifier = Modifier.height(8.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (sessionModel != null) {
                        TextButton(
                            onClick = {
                                onSelectModel(null)
                                onDismiss()
                            },
                        ) { Text("恢复 Runtime 默认") }
                    } else {
                        Spacer(modifier = Modifier.width(1.dp))
                    }
                    TextButton(onClick = onDismiss) { Text("完成") }
                }
            }
        }
    }
}

@Composable
private fun ModelOptionRow(
    option: ModelOptionDto,
    isSelected: Boolean,
    sessionModelParameters: Map<String, String>,
    onClick: () -> Unit,
) {
    val effortBadge = option.parameters.firstOrNull()?.let { param ->
        val id = if (isSelected) {
            sessionModelParameters[param.id] ?: param.defaultId
        } else {
            param.defaultId
        }
        id?.let { v -> param.values.find { it.id == v }?.label?.ifBlank { v } ?: v }
    }
    SelectionRadioRow(
        label = listOfNotNull(
            option.label.ifBlank { option.id },
            effortBadge,
        ).joinToString("  "),
        description = option.id,
        selected = isSelected,
        onClick = onClick,
    )
}

@Composable
private fun SelectionRadioRow(
    label: String,
    description: String?,
    selected: Boolean,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        RadioButton(selected = selected, onClick = onClick)
        Spacer(modifier = Modifier.width(8.dp))
        Column(modifier = Modifier.weight(1f)) {
            Text(label, style = MaterialTheme.typography.bodyMedium)
            if (description != null) {
                Text(
                    description,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
    }
}

/** 已知参数 id 的中文名；新参数沿用 daemon 给的 fallback label。 */
private fun parameterLabel(id: String, fallback: String): String = when (id) {
    "reasoningEffort" -> "Thinking effort"
    else -> fallback.ifBlank { id }
}
