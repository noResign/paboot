package com.noresign.paboot.ui

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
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
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import com.noresign.paboot.network.daemon.dto.McpServerDetailDto
import com.noresign.paboot.network.daemon.dto.McpServerDto
import com.noresign.paboot.network.daemon.dto.McpServerRequest
import com.noresign.paboot.network.daemon.dto.RuntimeSkillDto
import com.noresign.paboot.network.daemon.dto.SkillDto
import com.noresign.paboot.network.daemon.dto.UpsertSkillRequest
import com.noresign.paboot.viewmodel.McpSkillViewModel

private data class PairRow(val key: String, val value: String)

private data class McpDraft(
    val id: String?,
    val name: String,
    val transport: String,
    val command: String,
    val args: String,
    val env: List<PairRow>,
    val url: String,
    val headers: List<PairRow>,
    val enabled: Boolean,
)

private data class SkillDraft(
    val id: String,
    val name: String,
    val description: String,
    val whenToUse: String,
    val allowedTools: String,
    val body: String,
    /** 编辑已有技能时 id 不可改：改 id 会让保存变成「另存一份」，而不是重命名。 */
    val existing: Boolean = false,
    /** 详情里展示的包内文件路径。 */
    val bundlePaths: List<String> = emptyList(),
)

private val EMPTY_MCP = McpDraft(
    id = null,
    name = "",
    transport = "stdio",
    command = "",
    args = "",
    env = emptyList(),
    url = "",
    headers = emptyList(),
    enabled = true,
)

private fun transportLabel(value: String): String = when (value) {
    "http" -> "远程 HTTP"
    "sse" -> "远程 SSE"
    else -> "本地 stdio"
}

private fun McpServerDetailDto.toDraft(): McpDraft = McpDraft(
    id = id,
    name = name,
    transport = transport,
    command = command.orEmpty(),
    args = args.joinToString("\n"),
    env = env.entries.map { PairRow(it.key, it.value) },
    url = url.orEmpty(),
    headers = headers.entries.map { PairRow(it.key, it.value) },
    enabled = enabled,
)

private fun pairsToMap(pairs: List<PairRow>): Map<String, String> =
    pairs.mapNotNull { pair -> pair.key.trim().takeIf { it.isNotEmpty() }?.let { it to pair.value } }.toMap()

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun McpSkillScreen(
    workspaceId: String?,
    onBack: () -> Unit,
    viewModel: McpSkillViewModel = hiltViewModel(),
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    var tab by rememberSaveable { mutableStateOf(0) }

    var mcpDraft by remember { mutableStateOf<McpDraft?>(null) }
    var skillDraft by remember { mutableStateOf<SkillDraft?>(null) }
    var deleteMcpTarget by remember { mutableStateOf<McpServerDto?>(null) }
    var deleteSkillTarget by remember { mutableStateOf<SkillDto?>(null) }
    var deleteRuntimeTarget by remember { mutableStateOf<RuntimeSkillDto?>(null) }

    val context = LocalContext.current
    val importLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.OpenDocument()
    ) { uri ->
        if (uri != null) {
            val bytes = runCatching {
                context.contentResolver.openInputStream(uri)?.use { it.readBytes() }
            }.getOrNull()
            if (bytes != null) {
                val id = displayName(context, uri)
                    ?.removeSuffix(".zip")
                    ?.replace(Regex("[^A-Za-z0-9_-]+"), "-")
                    ?.trim('-')
                    ?.takeIf { it.isNotEmpty() }
                viewModel.importZip(bytes, id)
            }
        }
    }

    LaunchedEffect(workspaceId) { viewModel.load(workspaceId) }

    fun openMcpEditor(server: McpServerDto?) {
        viewModel.clearMessages()
        if (server == null) {
            mcpDraft = EMPTY_MCP
            return
        }
        viewModel.loadMcpDetail(server.id) { detail -> mcpDraft = detail?.toDraft() }
    }

    fun openSkillEditor(skill: SkillDto) {
        viewModel.clearMessages()
        val scopeWs = if (state.scope == "workspace") state.workspaceId else null
        viewModel.loadSkillDetail(scopeWs, skill.id) { detail ->
            skillDraft = detail?.let {
                SkillDraft(
                    id = it.id,
                    name = it.name,
                    description = it.description,
                    whenToUse = it.whenToUse.orEmpty(),
                    allowedTools = it.allowedTools.joinToString(", "),
                    body = it.body,
                    existing = true,
                    bundlePaths = it.files.mapNotNull { file ->
                        file.path.takeIf { path -> path != "SKILL.md" }
                    },
                )
            }
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text("MCP & 技能") },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回")
                    }
                },
                actions = {
                    if (tab == 0) {
                        TextButton(
                            enabled = !state.busy,
                            onClick = { openMcpEditor(null) },
                        ) {
                            Text("+ 新增")
                        }
                    }
                },
            )
        },
    ) { padding ->
        Column(modifier = Modifier.fillMaxSize().padding(padding)) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                FilterChip(selected = tab == 0, onClick = { tab = 0 }, label = { Text("MCP servers") })
                FilterChip(selected = tab == 1, onClick = { tab = 1 }, label = { Text("技能") })
            }
            state.error?.let { message ->
                Text(
                    message,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                )
            }
            state.notice?.let { message ->
                Text(
                    message,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
                )
            }
            if (state.loading) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator()
                }
            } else if (tab == 0) {
                McpList(
                    servers = state.mcpServers,
                    testResults = state.testResults,
                    busy = state.busy,
                    onEdit = { openMcpEditor(it) },
                    onTest = viewModel::testMcp,
                    onToggle = viewModel::toggleMcp,
                    onDelete = { deleteMcpTarget = it },
                )
            } else {
                SkillList(
                    scope = state.scope,
                    workspaceScopeAvailable = !state.workspaceId.isNullOrBlank(),
                    skills = state.skills,
                    runtimeSkills = state.runtimeSkills,
                    busy = state.busy,
                    onScope = viewModel::setScope,
                    onEdit = { openSkillEditor(it) },
                    onDelete = { deleteSkillTarget = it },
                    onToggleRuntime = { skill, runtime -> viewModel.toggleSkillRuntime(skill, runtime) },
                    onDeleteRuntime = { deleteRuntimeTarget = it },
                    onImport = {
                        importLauncher.launch(
                            arrayOf("application/zip", "application/x-zip-compressed", "application/octet-stream")
                        )
                    },
                )
            }
        }
    }

    mcpDraft?.let { draft ->
        McpEditorDialog(
            draft = draft,
            busy = state.busy,
            onChange = { mcpDraft = it },
            onDismiss = { mcpDraft = null },
            onSave = {
                val body = McpServerRequest(
                    name = draft.name.trim(),
                    transport = draft.transport,
                    command = if (draft.transport == "stdio") draft.command.trim() else null,
                    args = if (draft.transport == "stdio") {
                        draft.args.split("\n").map { it.trim() }.filter { it.isNotEmpty() }
                    } else {
                        null
                    },
                    env = if (draft.transport == "stdio") pairsToMap(draft.env) else null,
                    url = if (draft.transport == "stdio") null else draft.url.trim(),
                    headers = if (draft.transport == "stdio") null else pairsToMap(draft.headers),
                    enabled = draft.enabled,
                )
                viewModel.saveMcp(draft.id, body)
                mcpDraft = null
            },
        )
    }

    skillDraft?.let { draft ->
        SkillEditorDialog(
            draft = draft,
            busy = state.busy,
            onChange = { skillDraft = it },
            onDismiss = { skillDraft = null },
            onSave = {
                val scopeWs = if (state.scope == "workspace") state.workspaceId else null
                val body = UpsertSkillRequest(
                    name = draft.name.trim().takeIf { it.isNotEmpty() },
                    description = draft.description.trim(),
                    whenToUse = draft.whenToUse.trim(),
                    allowedTools = draft.allowedTools
                        .split(",")
                        .map { it.trim() }
                        .filter { it.isNotEmpty() },
                    body = draft.body,
                )
                viewModel.saveSkill(scopeWs, draft.id.trim(), body)
                skillDraft = null
            },
        )
    }

    deleteMcpTarget?.let { server ->
        AlertDialog(
            onDismissRequest = { deleteMcpTarget = null },
            title = { Text("删除 MCP server") },
            text = { Text("删除「${server.name}」？之后所有 run 都不再注入它。") },
            confirmButton = {
                TextButton(onClick = {
                    viewModel.deleteMcp(server)
                    deleteMcpTarget = null
                }) { Text("删除") }
            },
            dismissButton = {
                TextButton(onClick = { deleteMcpTarget = null }) { Text("取消") }
            },
        )
    }

    deleteSkillTarget?.let { skill ->
        val scopeWs = if (state.scope == "workspace") state.workspaceId else null
        AlertDialog(
            onDismissRequest = { deleteSkillTarget = null },
            title = { Text("删除技能") },
            text = { Text("删除「${skill.name}」？") },
            confirmButton = {
                TextButton(onClick = {
                    viewModel.deleteSkill(scopeWs, skill)
                    deleteSkillTarget = null
                }) { Text("删除") }
            },
            dismissButton = {
                TextButton(onClick = { deleteSkillTarget = null }) { Text("取消") }
            },
        )
    }

    deleteRuntimeTarget?.let { entry ->
        AlertDialog(
            onDismissRequest = { deleteRuntimeTarget = null },
            title = { Text("删除运行时技能") },
            text = {
                Text(
                    "从 ${runtimeLabel(entry.runtime)} 删除「${entry.name}」？\n\n" +
                        "路径：${entry.path}\n真实目录会被递归删除且无法恢复；符号链接只删链接本身。"
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    viewModel.deleteRuntimeSkill(entry)
                    deleteRuntimeTarget = null
                }) { Text("删除") }
            },
            dismissButton = {
                TextButton(onClick = { deleteRuntimeTarget = null }) { Text("取消") }
            },
        )
    }

    state.importConflict?.let { conflict ->
        AlertDialog(
            onDismissRequest = viewModel::dismissImportConflict,
            title = { Text("技能已存在") },
            text = { Text("同名技能已存在（${conflict.id ?: "自动识别"}），覆盖它？") },
            confirmButton = {
                TextButton(onClick = {
                    viewModel.dismissImportConflict()
                    viewModel.importZip(conflict.bytes, conflict.id, overwrite = true)
                }) { Text("覆盖") }
            },
            dismissButton = {
                TextButton(onClick = viewModel::dismissImportConflict) { Text("取消") }
            },
        )
    }
}

private fun runtimeLabel(runtime: String): String = when (runtime) {
    "claude" -> "Claude Code"
    "codex" -> "Codex"
    "dsh" -> "DSH"
    "antigravity" -> "Antigravity"
    else -> runtime
}

private fun displayName(context: Context, uri: Uri): String? {
    return runCatching {
        context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
            ?.use { cursor ->
                if (cursor.moveToFirst()) cursor.getString(0) else null
            }
    }.getOrNull() ?: uri.lastPathSegment?.substringAfterLast('/')
}

@Composable
private fun McpList(
    servers: List<McpServerDto>,
    testResults: Map<String, String>,
    busy: Boolean,
    onEdit: (McpServerDto) -> Unit,
    onTest: (McpServerDto) -> Unit,
    onToggle: (McpServerDto) -> Unit,
    onDelete: (McpServerDto) -> Unit,
) {
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        item {
            Text(
                "对所有 runtime 自动生效。Codex 只支持远程 HTTP，旧式 SSE 在 Codex 上会被跳过。",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        if (servers.isEmpty()) {
            item { Text("还没有自定义 MCP server。", style = MaterialTheme.typography.bodySmall) }
        }
        items(servers, key = { it.id }) { server ->
            Card(colors = CardDefaults.cardColors()) {
                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(server.name, style = MaterialTheme.typography.titleSmall)
                            Text(
                                transportLabel(server.transport) + if (server.enabled) "" else " · 已停用",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        Switch(
                            checked = server.enabled,
                            enabled = !busy,
                            onCheckedChange = { onToggle(server) },
                        )
                    }
                    Text(
                        if (server.transport == "stdio") {
                            (listOfNotNull(server.command) + server.args).joinToString(" ")
                        } else {
                            server.url.orEmpty()
                        },
                        style = MaterialTheme.typography.bodySmall,
                        fontFamily = FontFamily.Monospace,
                    )
                    val keys = if (server.transport == "stdio") server.envKeys else server.headerKeys
                    if (keys.isNotEmpty()) {
                        Text(
                            (if (server.transport == "stdio") "环境变量：" else "请求头：") + keys.joinToString(", "),
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        TextButton(onClick = { onEdit(server) }) { Text("编辑") }
                        TextButton(onClick = { onTest(server) }) { Text("测试") }
                        TextButton(onClick = { onDelete(server) }) { Text("删除") }
                    }
                    testResults[server.id]?.let {
                        Text(
                            it,
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun SkillList(
    scope: String,
    workspaceScopeAvailable: Boolean,
    skills: List<SkillDto>,
    runtimeSkills: List<RuntimeSkillDto>,
    busy: Boolean,
    onScope: (String) -> Unit,
    onEdit: (SkillDto) -> Unit,
    onDelete: (SkillDto) -> Unit,
    onToggleRuntime: (SkillDto, String) -> Unit,
    onDeleteRuntime: (RuntimeSkillDto) -> Unit,
    onImport: () -> Unit,
) {
    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        item {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FilterChip(
                    selected = scope == "user",
                    onClick = { onScope("user") },
                    label = { Text("全局") },
                )
                FilterChip(
                    selected = scope == "workspace",
                    enabled = workspaceScopeAvailable,
                    onClick = { onScope("workspace") },
                    label = { Text("当前工作区") },
                )
            }
        }
        item {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    "工作区技能优先于同名全局技能。卡片上的 runtime 标签控制同步到哪些；点掉即取消同步（只删链接，不删技能本身）。",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                OutlinedButton(enabled = !busy, onClick = onImport) { Text("导入 zip") }
            }
        }
        if (skills.isEmpty()) {
            item { Text("这个作用域还没有技能。", style = MaterialTheme.typography.bodySmall) }
        }
        items(skills, key = { it.id }) { skill ->
            Card {
                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(skill.name, style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                        Text(
                            if (skill.scope == "user") "全局" else "工作区",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    Text(
                        skill.id,
                        style = MaterialTheme.typography.labelSmall,
                        fontFamily = FontFamily.Monospace,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Text(skill.description, style = MaterialTheme.typography.bodySmall)
                    skill.whenToUse?.let {
                        Text(
                            "适用：$it",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    Row(
                        modifier = Modifier.horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        listOf("claude", "codex", "dsh", "antigravity").forEach { runtime ->
                            FilterChip(
                                selected = runtime in skill.runtimes,
                                enabled = !busy,
                                onClick = { onToggleRuntime(skill, runtime) },
                                label = { Text(runtimeLabel(runtime)) },
                            )
                        }
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        TextButton(enabled = !busy, onClick = { onEdit(skill) }) { Text("编辑") }
                        TextButton(enabled = !busy, onClick = { onDelete(skill) }) { Text("删除") }
                    }
                }
            }
        }

        item {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Spacer(modifier = Modifier.height(8.dp))
                Text("其他工具装的技能", style = MaterialTheme.typography.titleSmall)
                Text(
                    "扫描 Claude Code / Codex / DSH / Antigravity 自己的技能目录（跟随上方作用域），只显示不是 paboot 管的。",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        if (runtimeSkills.all { it.managedByPaboot }) {
            item {
                Text(
                    "这个作用域下没有其他工具安装的技能。",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        items(
            runtimeSkills.filter { !it.managedByPaboot },
            key = { "rt:${it.runtime}:${it.layout}:${it.id}" },
        ) { entry ->
            Card {
                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(entry.name, style = MaterialTheme.typography.titleSmall, modifier = Modifier.weight(1f))
                        Text(
                            runtimeLabel(entry.runtime) + if (entry.managedByPaboot) " · paboot 管理" else "",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    Text(
                        entry.id,
                        style = MaterialTheme.typography.labelSmall,
                        fontFamily = FontFamily.Monospace,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    Text(entry.description, style = MaterialTheme.typography.bodySmall)
                    Text(
                        entry.path,
                        style = MaterialTheme.typography.labelSmall,
                        fontFamily = FontFamily.Monospace,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    TextButton(
                        enabled = !busy && !entry.managedByPaboot,
                        onClick = { onDeleteRuntime(entry) },
                    ) {
                        Text(if (entry.managedByPaboot) "由 paboot 管理" else "删除")
                    }
                }
            }
        }
    }
}

@Composable
private fun McpEditorDialog(
    draft: McpDraft,
    busy: Boolean,
    onChange: (McpDraft) -> Unit,
    onDismiss: () -> Unit,
    onSave: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = { if (!busy) onDismiss() },
        title = { Text(if (draft.id == null) "新增 MCP server" else "编辑 MCP server") },
        text = {
            Column(
                modifier = Modifier.heightIn(max = 520.dp).verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                OutlinedTextField(
                    value = draft.name,
                    onValueChange = { onChange(draft.copy(name = it)) },
                    label = { Text("名称") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    listOf("stdio", "http", "sse").forEach { value ->
                        FilterChip(
                            selected = draft.transport == value,
                            onClick = { onChange(draft.copy(transport = value)) },
                            label = { Text(transportLabel(value)) },
                        )
                    }
                }
                if (draft.transport == "stdio") {
                    OutlinedTextField(
                        value = draft.command,
                        onValueChange = { onChange(draft.copy(command = it)) },
                        label = { Text("命令") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    OutlinedTextField(
                        value = draft.args,
                        onValueChange = { onChange(draft.copy(args = it)) },
                        label = { Text("参数（每行一个）") },
                        modifier = Modifier.fillMaxWidth(),
                    )
                    PairEditor(
                        label = "环境变量",
                        pairs = draft.env,
                        onChange = { onChange(draft.copy(env = it)) },
                    )
                } else {
                    OutlinedTextField(
                        value = draft.url,
                        onValueChange = { onChange(draft.copy(url = it)) },
                        label = { Text("URL") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    PairEditor(
                        label = "请求头",
                        pairs = draft.headers,
                        onChange = { onChange(draft.copy(headers = it)) },
                    )
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("启用", modifier = Modifier.weight(1f))
                    Switch(
                        checked = draft.enabled,
                        onCheckedChange = { onChange(draft.copy(enabled = it)) },
                    )
                }
            }
        },
        confirmButton = {
            TextButton(enabled = !busy && draft.name.isNotBlank(), onClick = onSave) { Text("保存") }
        },
        dismissButton = {
            TextButton(enabled = !busy, onClick = onDismiss) { Text("取消") }
        },
    )
}

@Composable
private fun SkillEditorDialog(
    draft: SkillDraft,
    busy: Boolean,
    onChange: (SkillDraft) -> Unit,
    onDismiss: () -> Unit,
    onSave: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = { if (!busy) onDismiss() },
        title = { Text(if (draft.id.isBlank()) "新增技能" else "编辑技能") },
        text = {
            Column(
                modifier = Modifier.heightIn(max = 560.dp).verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                OutlinedTextField(
                    value = draft.id,
                    onValueChange = { onChange(draft.copy(id = it)) },
                    label = { Text("ID") },
                    singleLine = true,
                    readOnly = draft.existing,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = draft.name,
                    onValueChange = { onChange(draft.copy(name = it)) },
                    label = { Text("名称") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = draft.description,
                    onValueChange = { onChange(draft.copy(description = it)) },
                    label = { Text("描述（必填）") },
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = draft.whenToUse,
                    onValueChange = { onChange(draft.copy(whenToUse = it)) },
                    label = { Text("适用场景（可选）") },
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = draft.allowedTools,
                    onValueChange = { onChange(draft.copy(allowedTools = it)) },
                    label = { Text("允许的工具（逗号分隔）") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = draft.body,
                    onValueChange = { onChange(draft.copy(body = it)) },
                    label = { Text("正文（Markdown）") },
                    modifier = Modifier.fillMaxWidth(),
                )
                if (draft.bundlePaths.isNotEmpty()) {
                    Text(
                        "包内文件：" + draft.bundlePaths.joinToString("、"),
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        },
        confirmButton = {
            TextButton(
                enabled = !busy && draft.id.isNotBlank() &&
                    draft.description.isNotBlank() && draft.body.isNotBlank(),
                onClick = onSave,
            ) { Text("保存") }
        },
        dismissButton = {
            TextButton(enabled = !busy, onClick = onDismiss) { Text("取消") }
        },
    )
}

@Composable
private fun PairEditor(label: String, pairs: List<PairRow>, onChange: (List<PairRow>) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(label, style = MaterialTheme.typography.labelMedium)
        pairs.forEachIndexed { index, pair ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(
                    value = pair.key,
                    onValueChange = { value ->
                        onChange(pairs.mapIndexed { i, item -> if (i == index) item.copy(key = value) else item })
                    },
                    label = { Text("键") },
                    singleLine = true,
                    modifier = Modifier.weight(1f),
                )
                Spacer(Modifier.width(6.dp))
                OutlinedTextField(
                    value = pair.value,
                    onValueChange = { value ->
                        onChange(pairs.mapIndexed { i, item -> if (i == index) item.copy(value = value) else item })
                    },
                    label = { Text("值") },
                    singleLine = true,
                    modifier = Modifier.weight(1.4f),
                )
                IconButton(onClick = { onChange(pairs.filterIndexed { i, _ -> i != index }) }) {
                    Icon(Icons.Rounded.Close, contentDescription = "移除")
                }
            }
        }
        OutlinedButton(onClick = { onChange(pairs + PairRow("", "")) }) { Text("添加一项") }
        HorizontalDivider()
    }
}
