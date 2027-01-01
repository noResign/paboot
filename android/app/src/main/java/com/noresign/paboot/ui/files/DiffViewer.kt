package com.noresign.paboot.ui.files

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.noresign.paboot.model.diff.SplitDiffKind
import com.noresign.paboot.model.diff.parseSplitDiff
import com.noresign.paboot.viewmodel.DiffUiState

private val DiffColumnWidth = 520.dp

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun DiffScreen(
    state: DiffUiState,
    onBack: () -> Unit,
    onOpenFullFile: () -> Unit,
    bottomOverlayPadding: Dp,
) {
    var split by remember { mutableStateOf(true) }
    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Text(
                        fileName(
                            when (state) {
                                is DiffUiState.Loading -> state.path
                                is DiffUiState.Ready -> state.diff.path
                                is DiffUiState.Error -> state.path
                            },
                        ),
                        style = MaterialTheme.typography.titleMedium.copy(fontFamily = FontFamily.Monospace),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                },
                navigationIcon = {
                    IconButton(onClick = onBack) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "返回")
                    }
                },
                actions = {
                    if (state is DiffUiState.Ready) {
                        TextButton(onClick = onOpenFullFile) { Text("全文") }
                    }
                    TextButton(onClick = { split = !split }) {
                        Text(if (split) "统一" else "并排")
                    }
                },
            )
        },
    ) { innerPadding ->
        Box(
            modifier = Modifier.fillMaxSize().padding(innerPadding),
            contentAlignment = Alignment.Center,
        ) {
            when (state) {
                is DiffUiState.Loading -> CircularProgressIndicator()
                is DiffUiState.Error -> Text(
                    state.message,
                    color = MaterialTheme.colorScheme.error,
                    modifier = Modifier.padding(20.dp),
                )
                is DiffUiState.Ready -> DiffContent(
                    state = state,
                    split = split,
                    bottomOverlayPadding = bottomOverlayPadding,
                )
            }
        }
    }
}

@Composable
private fun DiffContent(state: DiffUiState.Ready, split: Boolean, bottomOverlayPadding: Dp) {
    val diff = state.diff
    if (diff.binary) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            Text("暂不支持预览二进制文件", color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    } else {
        Column(modifier = Modifier.fillMaxSize()) {
            if (diff.truncated) {
                Text(
                    "内容过大，已截断",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.error,
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
                )
            }
            if (split) {
                SplitDiffContent(diff.patch, bottomOverlayPadding)
            } else {
                UnifiedDiffContent(diff.patch, bottomOverlayPadding)
            }
        }
    }
}

@Composable
private fun UnifiedDiffContent(patch: String, bottomOverlayPadding: Dp) {
    LazyColumn(
        modifier = Modifier.fillMaxSize().background(IdeBackground),
        contentPadding = PaddingValues(bottom = bottomOverlayPadding),
    ) {
        items(patch.split('\n')) { line ->
            val isHunk = line.startsWith("@@")
            Text(
                line,
                style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                color = diffLineColor(line),
                modifier = Modifier
                    .fillMaxWidth()
                    .background(if (isHunk) IdeHunkBackground else Color.Transparent)
                    .padding(horizontal = 12.dp, vertical = 2.dp),
            )
        }
    }
}

@Composable
private fun SplitDiffContent(patch: String, bottomOverlayPadding: Dp) {
    val rows = remember(patch) { parseSplitDiff(patch) }
    var expandedRow by remember(patch) { mutableStateOf<Int?>(null) }
    val horizontalState = rememberScrollState()
    val maxChars = remember(patch) { patch.split('\n').maxOfOrNull { it.length } ?: 0 }
    val columnWidth = remember(maxChars) { minOf(maxOf(DiffColumnWidth, (maxChars * 7).dp), 3200.dp) }
    LazyColumn(
        modifier = Modifier.fillMaxSize().background(IdeBackground),
        contentPadding = PaddingValues(bottom = bottomOverlayPadding),
    ) {
        itemsIndexed(rows) { index, row ->
            when (row.kind) {
                SplitDiffKind.HUNK -> Text(
                    row.fullText.orEmpty(),
                    style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                    color = IdeHunk,
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(IdeHunkBackground)
                        .padding(horizontal = 12.dp, vertical = 4.dp),
                )
                SplitDiffKind.META -> Text(
                    row.fullText.orEmpty(),
                    style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                    color = IdeMuted,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 2.dp),
                )
                SplitDiffKind.LINES -> {
                    val expanded = expandedRow == index
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(horizontalState)
                            .clickable { expandedRow = if (expanded) null else index }
                            .padding(vertical = 1.dp),
                        verticalAlignment = Alignment.Top,
                    ) {
                        SplitDiffCell(
                            lineNumber = row.oldLineNumber,
                            text = row.oldText,
                            color = if (row.oldText != null && row.newText == null) IdeDeleted else IdeText,
                            expanded = expanded,
                            modifier = Modifier.width(columnWidth),
                        )
                        Box(
                            modifier = Modifier
                                .width(1.dp)
                                .height(18.dp)
                                .background(IdeDivider)
                                .align(Alignment.CenterVertically),
                        )
                        SplitDiffCell(
                            lineNumber = row.newLineNumber,
                            text = row.newText,
                            color = if (row.newText != null && row.oldText == null) IdeAdded else IdeText,
                            expanded = expanded,
                            modifier = Modifier.width(columnWidth),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun SplitDiffCell(
    lineNumber: Int?,
    text: String?,
    color: Color,
    expanded: Boolean,
    modifier: Modifier = Modifier,
) {
    Row(modifier = modifier) {
        Text(
            lineNumber?.toString().orEmpty(),
            style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
            color = IdeMuted,
            modifier = Modifier.width(36.dp),
        )
        Text(
            text.orEmpty(),
            style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
            color = color,
            softWrap = expanded,
            maxLines = if (expanded) Int.MAX_VALUE else 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
    }
}

private fun diffLineColor(line: String): Color = when {
    line.startsWith("+") && !line.startsWith("+++") -> IdeAdded
    line.startsWith("-") && !line.startsWith("---") -> IdeDeleted
    line.startsWith("@@") -> IdeHunk
    else -> IdeText
}
