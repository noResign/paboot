package com.noresign.paboot.ui.files

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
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
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.mikepenz.markdown.compose.LocalOrderedListHandler
import com.mikepenz.markdown.m3.Markdown
import com.mikepenz.markdown.m3.markdownColor
import com.mikepenz.markdown.m3.markdownTypography
import com.noresign.paboot.ui.markdown.rememberSourceOrderedListHandler
import com.noresign.paboot.ui.theme.CodeBody
import com.noresign.paboot.viewmodel.FileContentUiState

internal val IdeBackground = Color(0xFF1E1E1E)
internal val IdeHunkBackground = Color(0xFF2D2D30)
internal val IdeText = Color(0xFFD4D4D4)
internal val IdeMuted = Color(0xFF858585)
internal val IdeAdded = Color(0xFF89D185)
internal val IdeDeleted = Color(0xFFF48771)
internal val IdeHunk = Color(0xFF569CD6)
internal val IdeDivider = Color(0xFF3C3C3C)

internal fun fileName(path: String): String = path.substringAfterLast('/').ifBlank { path }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun FileContentScreen(
    state: FileContentUiState,
    onBack: () -> Unit,
    bottomOverlayPadding: Dp,
) {
    val pathKey = when (state) {
        is FileContentUiState.Loading -> state.path
        is FileContentUiState.Ready -> state.content.path
        is FileContentUiState.Error -> state.path
    }
    var wrap by remember(pathKey) { mutableStateOf(true) }
    val isMarkdown = isMarkdownPath(pathKey)
    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Text(
                        fileName(pathKey),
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
                    TextButton(onClick = { wrap = !wrap }) {
                        Text(if (wrap) "不换行" else "自动换行")
                    }
                },
            )
        },
    ) { innerPadding ->
        when (state) {
            is FileContentUiState.Loading -> Box(
                Modifier.fillMaxSize().padding(innerPadding),
                contentAlignment = Alignment.Center,
            ) { CircularProgressIndicator() }
            is FileContentUiState.Error -> Box(
                Modifier.fillMaxSize().padding(innerPadding),
                contentAlignment = Alignment.Center,
            ) { Text(state.message, color = MaterialTheme.colorScheme.error) }
            is FileContentUiState.Ready -> {
                val content = state.content
                when {
                    content.binary -> Box(
                        Modifier.fillMaxSize().padding(innerPadding),
                        contentAlignment = Alignment.Center,
                    ) { Text("暂不支持预览二进制文件", color = MaterialTheme.colorScheme.onSurfaceVariant) }
                    else -> {
                        Column(modifier = Modifier.fillMaxSize().padding(innerPadding)) {
                            if (content.truncated) {
                                Text(
                                    "内容过大，已截断",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.error,
                                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 6.dp),
                                )
                            }
                            // 深色底放在整块内容容器上：短文件时 LazyColumn 可能只占文字宽度，
                            // 右侧会露出 Scaffold 的白底。
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .weight(1f)
                                    .background(IdeBackground),
                            ) {
                                if (isMarkdown) {
                                    FileMarkdownContent(content.content, wrap, bottomOverlayPadding)
                                } else {
                                    FileTextContent(content.content, wrap, bottomOverlayPadding)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

/** 纯文本查看器：等宽，可换行或按最长行横向滚动。 */
@Composable
private fun FileTextContent(text: String, wrap: Boolean, bottomOverlayPadding: Dp) {
    val lines = remember(text) { text.split('\n') }
    if (wrap) {
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(bottom = bottomOverlayPadding),
        ) {
            items(lines) { line ->
                Text(
                    line,
                    style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                    color = IdeText,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 2.dp),
                )
            }
        }
    } else {
        val maxChars = remember(lines) { lines.maxOfOrNull { it.length } ?: 0 }
        val lineWidth = remember(maxChars) { minOf(maxOf(360.dp, (maxChars * 7).dp), 3200.dp) }
        val horizontalState = rememberScrollState()
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(bottom = bottomOverlayPadding),
        ) {
            items(lines) { line ->
                Row(modifier = Modifier.horizontalScroll(horizontalState)) {
                    Text(
                        line,
                        style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
                        color = IdeText,
                        softWrap = false,
                        maxLines = 1,
                        modifier = Modifier.width(lineWidth).padding(horizontal = 12.dp),
                    )
                }
            }
        }
    }
}

/**
 * Markdown 文件按渲染结果展示；配色沿用文件查看器的 IDE 深色配色。
 *
 * 不换行时按源码最长行撑开内容宽度并整体横向滚动，与纯文本查看器 / iOS 的行为一致。
 */
@Composable
private fun FileMarkdownContent(markdown: String, wrap: Boolean, bottomOverlayPadding: Dp) {
    BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
        val viewportWidth = maxWidth
        val maxChars = remember(markdown) { markdown.lineSequence().maxOfOrNull { it.length } ?: 0 }
        val sourceWidth = remember(maxChars) { minOf(maxOf(360.dp, (maxChars * 7).dp), 3200.dp) }
        val contentWidth = if (wrap) viewportWidth else maxOf(viewportWidth, sourceWidth)

        Row(
            modifier = Modifier
                .fillMaxSize()
                .horizontalScroll(rememberScrollState()),
        ) {
            Column(
                modifier = Modifier
                    .width(contentWidth)
                    .fillMaxHeight()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = 12.dp, vertical = 12.dp)
                    .padding(bottom = bottomOverlayPadding),
            ) {
                CompositionLocalProvider(LocalOrderedListHandler provides rememberSourceOrderedListHandler()) {
                    Markdown(
                        content = markdown,
                        colors = fileMarkdownColors(),
                        typography = fileMarkdownTypography(),
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
        }
    }
}

@Composable
private fun fileMarkdownColors() = markdownColor(
    text = IdeText,
    codeText = IdeText,
    linkText = IdeHunk,
    inlineCodeText = IdeHunk,
    codeBackground = IdeHunkBackground,
    inlineCodeBackground = IdeHunkBackground,
    dividerColor = IdeDivider,
    tableText = IdeText,
    tableBackground = IdeHunkBackground,
)

@Composable
private fun fileMarkdownTypography() = markdownTypography(
    h1 = MaterialTheme.typography.titleMedium.copy(color = IdeText, fontWeight = FontWeight.Bold),
    h2 = MaterialTheme.typography.titleMedium.copy(color = IdeText, fontWeight = FontWeight.Bold),
    h3 = MaterialTheme.typography.titleSmall.copy(color = IdeText, fontWeight = FontWeight.SemiBold),
    h4 = MaterialTheme.typography.bodyMedium.copy(color = IdeText, fontWeight = FontWeight.SemiBold),
    h5 = MaterialTheme.typography.bodyMedium.copy(color = IdeText, fontWeight = FontWeight.SemiBold),
    h6 = MaterialTheme.typography.bodyMedium.copy(color = IdeText, fontWeight = FontWeight.SemiBold),
    text = MaterialTheme.typography.bodyMedium.copy(color = IdeText),
    paragraph = MaterialTheme.typography.bodyMedium.copy(color = IdeText),
    ordered = MaterialTheme.typography.bodyMedium.copy(color = IdeText),
    bullet = MaterialTheme.typography.bodyMedium.copy(color = IdeText),
    list = MaterialTheme.typography.bodyMedium.copy(color = IdeText),
    code = CodeBody.copy(color = IdeText),
    inlineCode = CodeBody,
    quote = MaterialTheme.typography.bodyMedium.copy(color = IdeMuted),
    link = MaterialTheme.typography.bodyMedium.copy(
        color = IdeHunk,
        textDecoration = TextDecoration.Underline,
    ),
)

private fun isMarkdownPath(path: String): Boolean {
    val ext = path.substringAfterLast('.', "").lowercase()
    return ext == "md" || ext == "markdown"
}
