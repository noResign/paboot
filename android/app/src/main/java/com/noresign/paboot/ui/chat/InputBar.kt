package com.noresign.paboot.ui.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Mic
import androidx.compose.material.icons.rounded.Stop
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.input.pointer.changedToUpIgnoreConsumed
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp
import coil.compose.AsyncImage
import com.noresign.paboot.model.chat.AttachmentDraft

internal data class MentionCandidate(val id: String, val name: String)

@Composable
internal fun InputBar(
    input: TextFieldValue,
    streaming: Boolean,
    recording: Boolean,
    transcribing: Boolean,
    attachments: List<AttachmentDraft>,
    uploading: Boolean,
    canAttach: Boolean,
    mentionAgents: List<MentionCandidate> = emptyList(),
    onPickImages: () -> Unit,
    onRemoveAttachment: (String) -> Unit,
    onInputChange: (TextFieldValue) -> Unit,
    onSend: () -> Unit,
    onStop: () -> Unit,
    onMicPress: () -> Unit,
    onMicRelease: () -> Unit,
    onMicCancel: () -> Unit,
    onMicCancelArmed: (Boolean) -> Unit,
) {
    val sendable = input.text.isNotBlank() || attachments.any { it.remoteId != null }
    val hasText = input.text.isNotBlank()
    val density = LocalDensity.current
    var preview by remember { mutableStateOf<AttachmentDraft?>(null) }
    Column(modifier = Modifier.fillMaxWidth()) {
        if (attachments.isNotEmpty()) {
            LazyRow(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 8.dp, vertical = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                items(attachments, key = { it.localId }) { attachment ->
                    AttachmentChip(attachment, onRemoveAttachment, onPreview = { preview = it })
                }
            }
        }
        attachments.firstOrNull { it.error != null }?.let { failed ->
            Text(
                failed.error.orEmpty(),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.error,
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 2.dp),
            )
        }
        Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            BasicTextField(
                value = input,
                onValueChange = onInputChange,
                modifier = Modifier
                    .weight(1f)
                    .background(Color.Transparent)
                    .padding(start = 12.dp, end = 4.dp, top = 12.dp, bottom = 12.dp),
                singleLine = true,
                textStyle = MaterialTheme.typography.bodyMedium.copy(color = MaterialTheme.colorScheme.onSurface),
                cursorBrush = androidx.compose.ui.graphics.SolidColor(MaterialTheme.colorScheme.primary),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                keyboardActions = KeyboardActions(
                    onSend = { if (sendable && !uploading) onSend() },
                ),
                decorationBox = { innerTextField ->
                    Box {
                        if (input.text.isEmpty()) {
                            Text(
                                when {
                                    uploading -> "图片上传中…"
                                    mentionAgents.size > 1 -> "输入指令，@ 可指定 Bot…"
                                    else -> "输入指令…"
                                },
                                style = MaterialTheme.typography.bodyMedium,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        innerTextField()
                    }
                },
            )
            if (streaming && !sendable) {
                FilledIconButton(
                    onClick = onStop,
                    colors = IconButtonDefaults.filledIconButtonColors(
                        containerColor = lerp(
                            MaterialTheme.colorScheme.surface,
                            MaterialTheme.colorScheme.primary,
                            0.6f,
                        ),
                        contentColor = MaterialTheme.colorScheme.onSurface,
                    ),
                    modifier = Modifier.size(40.dp),
                ) {
                    Icon(Icons.Rounded.Stop, contentDescription = "停止", modifier = Modifier.size(19.dp))
                }
            } else {
                if (streaming) {
                    IconButton(onClick = onStop) {
                        Icon(
                            Icons.Rounded.Stop,
                            contentDescription = "停止",
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                // 「+ / 语音」贴着输入框最右；一旦有文字就换成发送按钮，减少拥挤。
                if (!hasText && !streaming) {
                    IconButton(
                        onClick = onPickImages,
                        enabled = canAttach && !uploading && attachments.size < 8,
                    ) {
                        Icon(
                            Icons.Rounded.Add,
                            contentDescription = "添加图片",
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    // 按住说话：录音期间浮层盖住输入区，这里只负责手势与图标状态。
                    Box(
                        modifier = Modifier
                            .size(40.dp)
                            .clip(RoundedCornerShape(20.dp))
                            .pointerInput(transcribing, uploading) {
                                if (transcribing || uploading) return@pointerInput
                                val cancelThreshold = with(density) { 56.dp.toPx() }
                                awaitEachGesture {
                                    val down = awaitFirstDown(requireUnconsumed = false)
                                    onMicPress()
                                    var cancelled = false
                                    while (true) {
                                        val event = awaitPointerEvent()
                                        val change = event.changes.firstOrNull { it.id == down.id } ?: break
                                        val draggedUp = down.position.y - change.position.y
                                        if (!cancelled && draggedUp > cancelThreshold) {
                                            cancelled = true
                                            onMicCancelArmed(true)
                                        } else if (cancelled && draggedUp <= cancelThreshold) {
                                            cancelled = false
                                            onMicCancelArmed(false)
                                        }
                                        if (change.changedToUpIgnoreConsumed()) break
                                    }
                                    if (cancelled) onMicCancel() else onMicRelease()
                                }
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            Icons.Rounded.Mic,
                            contentDescription = if (recording) "松开结束" else "按住说话",
                            tint = if (recording) {
                                MaterialTheme.colorScheme.error
                            } else {
                                MaterialTheme.colorScheme.onSurfaceVariant
                            },
                        )
                    }
                }
                if (sendable) {
                    FilledIconButton(
                        onClick = onSend,
                        enabled = !uploading,
                        colors = IconButtonDefaults.filledIconButtonColors(
                            containerColor = lerp(
                                MaterialTheme.colorScheme.surface,
                                MaterialTheme.colorScheme.primary,
                                0.6f,
                            ),
                            contentColor = MaterialTheme.colorScheme.onSurface,
                        ),
                        modifier = Modifier.size(40.dp),
                    ) {
                        Icon(
                            Icons.AutoMirrored.Filled.Send,
                            contentDescription = "发送",
                            modifier = Modifier.size(19.dp),
                        )
                    }
                }
            }
        }
    }
    preview?.let { image ->
        Dialog(onDismissRequest = { preview = null }) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(12.dp),
                contentAlignment = Alignment.Center,
            ) {
                AsyncImage(
                    model = image.previewUri,
                    contentDescription = "图片预览",
                    contentScale = ContentScale.Fit,
                    modifier = Modifier
                        .fillMaxSize()
                        .clickable { preview = null },
                )
            }
        }
    }
}

@Composable
private fun AttachmentChip(
    attachment: AttachmentDraft,
    onRemove: (String) -> Unit,
    onPreview: (AttachmentDraft) -> Unit,
) {
    Box(modifier = Modifier.size(64.dp)) {
        AsyncImage(
            model = attachment.previewUri,
            contentDescription = null,
            contentScale = ContentScale.Crop,
            modifier = Modifier
                .size(64.dp)
                .clip(RoundedCornerShape(10.dp))
                .background(MaterialTheme.colorScheme.surfaceVariant)
                .clickable { onPreview(attachment) },
        )
        if (attachment.uploading) {
            Box(
                modifier = Modifier
                    .size(64.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(Color.Black.copy(alpha = 0.35f)),
                contentAlignment = Alignment.Center,
            ) {
                CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
            }
        }
        IconButton(
            onClick = { onRemove(attachment.localId) },
            modifier = Modifier
                .size(22.dp)
                .align(Alignment.TopEnd),
        ) {
            Icon(
                Icons.Rounded.Close,
                contentDescription = "移除图片",
                tint = Color.White,
                modifier = Modifier.size(14.dp),
            )
        }
    }
}

private data class MentionToken(val start: Int, val query: String)

@Composable
internal fun MentionOverlayBar(
    input: TextFieldValue,
    candidates: List<MentionCandidate>,
    onInputChange: (TextFieldValue) -> Unit,
    modifier: Modifier = Modifier,
) {
    val token = remember(input) { mentionTokenAt(input.text, input.selection.start) } ?: return
    val matches = remember(token, candidates) {
        if (candidates.isEmpty()) emptyList()
        else {
            val q = token.query.trim().lowercase()
            candidates.filter { q.isEmpty() || it.name.lowercase().contains(q) }
        }
    }
    if (matches.isEmpty()) return

    Surface(
        modifier = modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 6.dp),
        shape = RoundedCornerShape(16.dp),
        color = MaterialTheme.colorScheme.surface,
        tonalElevation = 3.dp,
        shadowElevation = 6.dp,
    ) {
        LazyRow(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 10.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            items(matches, key = { it.id }) { agent ->
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(14.dp))
                        .background(MaterialTheme.colorScheme.secondaryContainer)
                        .clickable {
                            val before = input.text.substring(0, token.start)
                            val after = input.text.substring(input.selection.start.coerceIn(token.start, input.text.length))
                            val inserted = "@${agent.name} "
                            val nextText = before + inserted + after
                            val nextCursor = before.length + inserted.length
                            onInputChange(TextFieldValue(nextText, TextRange(nextCursor)))
                        }
                        .padding(horizontal = 10.dp, vertical = 6.dp),
                ) {
                    Text(
                        text = "@${agent.name}",
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSecondaryContainer,
                    )
                }
            }
        }
    }
}

private fun mentionTokenAt(text: String, caret: Int): MentionToken? {
    val end = caret.coerceIn(0, text.length)
    val before = text.substring(0, end)
    val at = before.lastIndexOf('@')
    if (at < 0) return null
    val query = before.substring(at + 1)
    if (query.length > 40 || query.any { it.isWhitespace() }) return null
    if (at > 0) {
        val prev = before[at - 1]
        if (prev.isLetterOrDigit() || prev == '_') return null
    }
    return MentionToken(start = at, query = query)
}
