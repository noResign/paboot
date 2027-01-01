package com.noresign.paboot.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.hilt.navigation.compose.hiltViewModel
import com.noresign.paboot.network.daemon.dto.KnowledgeDocDetailDto
import com.noresign.paboot.network.daemon.dto.KnowledgeDocDto
import com.noresign.paboot.ui.theme.CodeBody
import com.noresign.paboot.viewmodel.KnowledgeListUiState
import com.noresign.paboot.viewmodel.KnowledgeViewModel
import kotlinx.coroutines.delay

private data class KnowledgeDirectoryGroup(
    val key: String,
    val title: String,
    val documents: List<KnowledgeDocDto>,
)

private val DIRECTORY_ORDER = listOf(
    "" to "工作区总览",
    "conventions" to "conventions/ · 规范",
    "requirements" to "requirements/ · 需求",
    "knowledge" to "knowledge/ · 资料",
    "plans" to "plans/ · 方案",
)

private fun topDirOf(path: String): String {
    val slash = path.indexOf('/')
    return if (slash < 0) "" else path.substring(0, slash)
}

private fun relativeInDir(path: String, topDir: String): String {
    if (topDir.isEmpty()) return path
    val prefix = "$topDir/"
    return if (path.startsWith(prefix)) path.removePrefix(prefix) else path
}

private fun groupByDirectory(documents: List<KnowledgeDocDto>): List<KnowledgeDirectoryGroup> {
    val visible = documents.filter { it.reviewStatus != "missing" }
    val buckets = linkedMapOf<String, MutableList<KnowledgeDocDto>>()
    for (doc in visible) {
        val key = topDirOf(doc.path)
        buckets.getOrPut(key) { mutableListOf() }.add(doc)
    }
    val ordered = mutableListOf<KnowledgeDirectoryGroup>()
    for ((key, title) in DIRECTORY_ORDER) {
        val docs = buckets.remove(key) ?: continue
        ordered.add(
            KnowledgeDirectoryGroup(
                key = key,
                title = title,
                documents = docs.sortedBy { it.path },
            ),
        )
    }
    for ((key, docs) in buckets) {
        ordered.add(
            KnowledgeDirectoryGroup(
                key = key,
                title = "$key/",
                documents = docs.sortedBy { it.path },
            ),
        )
    }
    return ordered
}

/**
 * K0 知识库（Android：按目录层级浏览文档正文；编辑留在桌面端）。
 *
 * Full navigation destination: top-bar back returns detail → list → previous.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun KnowledgeScreen(
    workspaceId: String,
    onBack: () -> Unit,
    viewModel: KnowledgeViewModel = hiltViewModel(),
) {
    val listState by viewModel.listState.collectAsStateWithLifecycle()
    val detail by viewModel.detail.collectAsStateWithLifecycle()
    val detailLoading by viewModel.detailLoading.collectAsStateWithLifecycle()
    val message by viewModel.message.collectAsStateWithLifecycle()

    var query by remember { mutableStateOf("") }

    LaunchedEffect(workspaceId, query) {
        if (query.isNotBlank()) delay(200)
        viewModel.load(
            workspaceId = workspaceId,
            q = query.trim().ifEmpty { null },
        )
    }
    LaunchedEffect(message) {
        if (message != null) {
            delay(2600)
            viewModel.clearMessage()
        }
    }

    BackHandler(enabled = detail != null) { viewModel.closeDetail() }

    Scaffold(
        topBar = {
            TopAppBar(
                title = { Text(if (detail != null) "文档详情" else "知识库") },
                navigationIcon = {
                    IconButton(
                        onClick = {
                            if (detail != null) viewModel.closeDetail() else onBack()
                        },
                    ) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回")
                    }
                },
            )
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .verticalScroll(rememberScrollState())
                .padding(start = 20.dp, end = 20.dp, bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            message?.let {
                Text(it, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
            }

            val current = detail
            if (current != null) {
                KnowledgeDetail(
                    detail = current,
                    loading = detailLoading,
                )
            } else {
                OutlinedTextField(
                    value = query,
                    onValueChange = { query = it },
                    modifier = Modifier.fillMaxWidth(),
                    placeholder = { Text("搜索标题、路径或正文") },
                    singleLine = true,
                )
                when (val state = listState) {
                    is KnowledgeListUiState.Loading -> CircularProgressIndicator(
                        modifier = Modifier.padding(vertical = 24.dp),
                    )
                    is KnowledgeListUiState.Error -> Text(
                        state.message,
                        color = MaterialTheme.colorScheme.error,
                        style = MaterialTheme.typography.bodySmall,
                    )
                    is KnowledgeListUiState.Content -> {
                        val groups = remember(state.documents) { groupByDirectory(state.documents) }
                        val repoInstructions = state.repoInstructions
                        val hasRootGroup = groups.any { it.key == "" }
                        if (groups.isEmpty() && repoInstructions == null) {
                            Text(
                                if (query.isNotBlank()) "未找到匹配「${query.trim()}」的文档。" else "暂无知识文档。",
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        } else {
                            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                                if (repoInstructions != null && !hasRootGroup) {
                                    val source = repoInstructions.source ?: "CLAUDE.md"
                                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                        Text(
                                            "工作区总览",
                                            style = MaterialTheme.typography.labelMedium,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                        KnowledgeRow(
                                            doc = KnowledgeDocDto(
                                                id = "__repo_instructions__",
                                                title = source,
                                                path = source,
                                                origin = "user",
                                            ),
                                            subPath = if (repoInstructions.files.size > 1) {
                                                repoInstructions.files.joinToString(" · ")
                                            } else {
                                                "仓库根目录 · $source"
                                            },
                                        ) { viewModel.openRepoInstructions(repoInstructions) }
                                    }
                                }
                                groups.forEach { group ->
                                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                        Text(
                                            group.title,
                                            style = MaterialTheme.typography.labelMedium,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                        if (group.key == "" && repoInstructions != null) {
                                            val source = repoInstructions.source ?: "CLAUDE.md"
                                            KnowledgeRow(
                                                doc = KnowledgeDocDto(
                                                    id = "__repo_instructions__",
                                                    title = source,
                                                    path = source,
                                                    origin = "user",
                                                ),
                                                subPath = if (repoInstructions.files.size > 1) {
                                                    repoInstructions.files.joinToString(" · ")
                                                } else {
                                                    "仓库根目录 · $source"
                                                },
                                            ) { viewModel.openRepoInstructions(repoInstructions) }
                                        }
                                        group.documents.forEach { doc ->
                                            KnowledgeRow(
                                                doc = doc,
                                                subPath = relativeInDir(doc.path, group.key),
                                            ) { viewModel.open(doc.id) }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun KnowledgeRow(
    doc: KnowledgeDocDto,
    subPath: String,
    onClick: () -> Unit,
) {
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
    ) {
        Column(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(3.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    doc.title,
                    modifier = Modifier.weight(1f),
                    style = MaterialTheme.typography.titleSmall,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (doc.origin == "agent") {
                    Text(
                        "AI",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.primary,
                    )
                }
            }
            Text(
                subPath,
                style = CodeBody,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
private fun KnowledgeDetail(
    detail: KnowledgeDocDetailDto,
    loading: Boolean,
) {
    if (loading) {
        CircularProgressIndicator(modifier = Modifier.padding(vertical = 24.dp))
        return
    }
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(detail.title, style = MaterialTheme.typography.titleMedium)
        Text(
            detail.path.replace("/", " / "),
            style = CodeBody,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Text(
            detail.body.ifEmpty { "（正文为空）" },
            style = MaterialTheme.typography.bodyMedium,
            fontFamily = FontFamily.Monospace,
        )
    }
}
