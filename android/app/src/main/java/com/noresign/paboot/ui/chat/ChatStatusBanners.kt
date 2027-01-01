package com.noresign.paboot.ui.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import com.noresign.paboot.model.chat.ContextUsage
import com.noresign.paboot.ui.component.ContextRing
import com.noresign.paboot.ui.theme.LocalSemanticColors
import com.noresign.paboot.util.formatTokens

/**
 * 断线重连中的提示条（设计规范 §7.5 的 `reconnecting` 态：琥珀转圈 + 文案）。
 * run 仍在电脑上跑，所以这里不打断阅读、也不清空消息，只提示"正在续上"。
 */
@Composable
internal fun ReconnectBanner() {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surfaceVariant)
            .padding(horizontal = 16.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        CircularProgressIndicator(
            modifier = Modifier.size(14.dp),
            strokeWidth = 2.dp,
            color = LocalSemanticColors.current.warning,
        )
        Spacer(modifier = Modifier.width(8.dp))
        Text(
            text = "连接断开，正在重连…",
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

/**
 * 顶栏的上下文占用指示（docs/ui/mobile/pages/chat.md §6.3）：平时只占一个圆环，把宽度留给标题，
 * 点开才显示具体数值与百分比。
 *
 * 运行时不给窗口大小（Claude）时画不出比例，改用等宽小字显示占用量——一个空圆环会被读成
 * 「0%」，比不画还糟。
 */
@Composable
internal fun ContextIndicator(usage: ContextUsage) {
    var expanded by remember { mutableStateOf(false) }
    // percent 是算出来的（自定义 getter），取一次复用，别每处再算一遍。
    val percent = usage.percent
    Box {
        IconButton(
            onClick = { expanded = true },
            modifier = Modifier.semantics { contentDescription = "上下文占用 ${usage.display}" },
        ) {
            if (percent != null) {
                ContextRing(percent = percent)
            } else {
                Text(
                    text = formatTokens(usage.tokens),
                    style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            DropdownMenuItem(
                text = { Text("上下文 ${usage.display}") },
                onClick = { expanded = false },
            )
        }
    }
}
