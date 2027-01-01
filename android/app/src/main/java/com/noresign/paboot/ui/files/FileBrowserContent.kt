package com.noresign.paboot.ui.files

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.waitForUpOrCancellation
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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.Description
import androidx.compose.material.icons.rounded.Folder
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.noresign.paboot.network.daemon.dto.FileEntryDto
import com.noresign.paboot.viewmodel.FileBrowserUiState
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

@Composable
internal fun FileBrowserContent(
    state: FileBrowserUiState,
    bottomOverlayPadding: Dp,
    query: String,
    onQueryChange: (String) -> Unit,
    onBrowse: (String?) -> Unit,
    onLoadMore: () -> Unit,
    onOpenFile: (FileEntryDto) -> Unit,
    onRetry: () -> Unit,
) {
    val visibleEntries = remember(state.entries, query) {
        if (query.isBlank()) state.entries else state.entries.filter { it.name.contains(query, ignoreCase = true) }
    }
    val parent = state.parent
    val focusManager = LocalFocusManager.current
    val keyboardController = LocalSoftwareKeyboardController.current
    val dismissInput: () -> Unit = {
        focusManager.clearFocus()
        keyboardController?.hide()
        Unit
    }
    val dismissAndBrowse: (String?) -> Unit = { path ->
        dismissInput()
        onBrowse(path)
    }
    var searchBounds by remember { mutableStateOf<Rect?>(null) }
    var rootPosition by remember { mutableStateOf(Offset.Zero) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .onGloballyPositioned { rootPosition = it.positionInRoot() }
            .pointerInput(Unit) {
                val touchSlop = viewConfiguration.touchSlop
                awaitEachGesture {
                    val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                    val up = waitForUpOrCancellation(pass = PointerEventPass.Initial)
                    if (up != null && (up.position - down.position).getDistance() <= touchSlop) {
                        val tapInRoot = down.position + rootPosition
                        if (searchBounds?.contains(tapInRoot) != true) dismissInput()
                    }
                }
            },
    ) {
        val breadcrumbScroll = rememberScrollState()
        LaunchedEffect(state.path, breadcrumbScroll.maxValue) {
            breadcrumbScroll.scrollTo(breadcrumbScroll.maxValue)
        }
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(28.dp)
                .padding(horizontal = 20.dp)
                .horizontalScroll(breadcrumbScroll),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            breadcrumbs(state.path).forEachIndexed { index, crumb ->
                if (index > 0) {
                    Text(
                        "/",
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        style = MaterialTheme.typography.labelMedium.copy(fontFamily = FontFamily.Monospace),
                        modifier = Modifier.padding(horizontal = 2.dp),
                    )
                }
                Text(
                    crumb.label,
                    style = MaterialTheme.typography.labelMedium.copy(
                        fontFamily = FontFamily.Monospace,
                        fontWeight = if (index == 0) FontWeight.SemiBold else FontWeight.Normal,
                    ),
                    color = if (index == 0) MaterialTheme.colorScheme.primary
                    else MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier
                        .clickable { dismissAndBrowse(crumb.path) }
                        .padding(horizontal = 2.dp, vertical = 4.dp),
                )
            }
        }
        CompactSearchField(
            value = query,
            onValueChange = onQueryChange,
            placeholder = "筛选当前目录",
            onSearch = dismissInput,
            modifier = Modifier
                .padding(start = 20.dp, end = 20.dp, top = 4.dp, bottom = 4.dp)
                .onGloballyPositioned { searchBounds = it.boundsInRoot() },
        )

        LazyColumn(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
            contentPadding = PaddingValues(
                start = 20.dp,
                top = 8.dp,
                end = 20.dp,
                bottom = 12.dp + bottomOverlayPadding,
            ),
            verticalArrangement = Arrangement.spacedBy(0.dp),
        ) {
            if (parent != null) {
                item(key = "__up__") {
                    UpRow(onClick = { dismissAndBrowse(parent) })
                }
            }
            if (state.loading && state.entries.isEmpty()) {
                item {
                    Box(
                        Modifier.fillMaxWidth().padding(32.dp),
                        contentAlignment = Alignment.Center,
                    ) { CircularProgressIndicator() }
                }
            }

            state.error?.let { message ->
                item { FilesErrorContent(message, onRetry) }
            }

            if (visibleEntries.isEmpty() && query.isNotBlank()) {
                item { Text("当前目录没有匹配项", color = MaterialTheme.colorScheme.onSurfaceVariant) }
            }

            items(visibleEntries, key = { it.path }) { entry ->
                FileEntryRow(
                    entry = entry,
                    onOpen = {
                        dismissInput()
                        onOpenFile(entry)
                    },
                    onBrowse = { path ->
                        dismissInput()
                        onBrowse(path)
                    },
                )
            }

            if (state.nextCursor != null) {
                item {
                    OutlinedButton(
                        onClick = { dismissInput(); onLoadMore() },
                        enabled = !state.loadingMore,
                        modifier = Modifier.fillMaxWidth(),
                    ) { Text(if (state.loadingMore) "加载中…" else "加载更多") }
                }
            }
        }
    }
}

@Composable
internal fun FilesErrorContent(message: String, onRetry: () -> Unit) {
    Column(
        modifier = Modifier.fillMaxWidth().padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Text(message, color = MaterialTheme.colorScheme.error)
        Spacer(modifier = Modifier.height(12.dp))
        OutlinedButton(onClick = onRetry) { Text("重试") }
    }
}

private data class Breadcrumb(val label: String, val path: String?)

private fun breadcrumbs(path: String): List<Breadcrumb> {
    // 根不一定是工作区（可以切到任意目录），所以第一段用中性名。
    val items = mutableListOf(Breadcrumb("根目录", null))
    var current = ""
    for (part in path.split('/').filter { it.isNotBlank() }) {
        current = if (current.isEmpty()) part else "$current/$part"
        items += Breadcrumb(part, current)
    }
    return items
}

@Composable
private fun CompactSearchField(
    value: String,
    onValueChange: (String) -> Unit,
    placeholder: String,
    onSearch: () -> Unit,
    modifier: Modifier = Modifier,
) {
    BasicTextField(
        value = value,
        onValueChange = onValueChange,
        singleLine = true,
        textStyle = MaterialTheme.typography.bodySmall.copy(color = MaterialTheme.colorScheme.onSurface),
        cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        keyboardActions = KeyboardActions(onSearch = { onSearch() }),
        modifier = modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(8.dp))
            .padding(horizontal = 10.dp, vertical = 8.dp),
        decorationBox = { innerTextField ->
            Box {
                if (value.isEmpty()) {
                    Text(
                        placeholder,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                innerTextField()
            }
        },
    )
}

/** 「全部文件」里的上一级入口：与 iOS 相同，作为列表首行而不是独立按钮。 */
@Composable
private fun UpRow(onClick: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick)
            .padding(vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            imageVector = Icons.Rounded.ArrowUpward,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(22.dp),
        )
        Spacer(modifier = Modifier.width(12.dp))
        Text(
            "上一级",
            style = MaterialTheme.typography.bodyMedium,
            modifier = Modifier.weight(1f),
        )
        Icon(
            imageVector = Icons.Rounded.ChevronRight,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(18.dp),
        )
    }
}

@Composable
private fun FileEntryRow(
    entry: FileEntryDto,
    onOpen: () -> Unit,
    onBrowse: (String?) -> Unit,
) {
    val isDirectory = entry.type == "directory"
    val detail = buildList {
        if (!isDirectory) entry.size?.let { add(formatBytes(it)) }
        entry.modifiedAt?.let { add(formatTime(it)) }
    }.joinToString(" · ")

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clickable { if (isDirectory) onBrowse(entry.path) else onOpen() }
            .padding(vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            imageVector = if (isDirectory) Icons.Rounded.Folder else Icons.Rounded.Description,
            contentDescription = null,
            tint = if (isDirectory) MaterialTheme.colorScheme.primary
            else MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(22.dp),
        )
        Spacer(modifier = Modifier.width(12.dp))
        Text(
            entry.name,
            style = MaterialTheme.typography.bodyMedium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        if (detail.isNotEmpty()) {
            Spacer(modifier = Modifier.width(8.dp))
            Text(
                detail,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
            )
        }
        if (isDirectory) {
            Spacer(modifier = Modifier.width(4.dp))
            Icon(
                imageVector = Icons.Rounded.ChevronRight,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.size(18.dp),
            )
        }
    }
}

private fun formatBytes(bytes: Long): String = when {
    bytes < 1024 -> "$bytes B"
    bytes < 1024 * 1024 -> String.format("%.1f KB", bytes / 1024.0)
    else -> String.format("%.1f MB", bytes / 1024.0 / 1024.0)
}

private fun formatTime(epochMs: Long): String =
    SimpleDateFormat("MM-dd HH:mm", Locale.getDefault()).format(Date(epochMs))
