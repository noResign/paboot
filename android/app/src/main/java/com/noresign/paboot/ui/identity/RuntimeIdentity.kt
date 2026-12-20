package com.noresign.paboot.ui.identity

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Bolt
import androidx.compose.material.icons.rounded.Build
import androidx.compose.material.icons.rounded.SmartToy
import androidx.compose.material.icons.rounded.Terminal
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import com.noresign.paboot.ui.theme.DesignColors
import com.noresign.paboot.network.daemon.dto.AgentDto

/**
 * 一个 runtime（agent）的 UI 身份：图标 + 主题色 + 展示名（docs/ui/shared/design-principles.md §5.2）。
 * 新增 agent 只需在 [RuntimeIdentities] 的 table 里加一行，不改布局。
 */
data class RuntimeIdentity(
    val id: String,
    val displayName: String,
    val icon: ImageVector,
    val color: Color,
)

object RuntimeIdentities {

    private val table = mapOf(
        "claude" to RuntimeIdentity(
            id = "claude",
            displayName = "Claude Code",
            icon = Icons.Rounded.SmartToy,
            color = DesignColors.ClaudeOrange,
        ),
        // 图标用 §5.1 已有的 `terminal` 语义名，和 Claude 的 `smart_toy` 区分开——
        // 两个 agent 同图标时，选择器里只剩颜色可分辨。
        "codex" to RuntimeIdentity("codex", "Codex", Icons.Rounded.Terminal, Color(0xFF10A37F)),
        "deepseek" to RuntimeIdentity("deepseek", "DeepSeek Harness", Icons.Rounded.Bolt, Color(0xFF4D6BFE)),
        "antigravity" to RuntimeIdentity("antigravity", "Antigravity", Icons.Rounded.Bolt, Color(0xFF4285F4)),
        "builtin" to RuntimeIdentity("builtin", "Builtin", Icons.Rounded.Build, Color(0xFF7C3AED)),
    )

    /** 未知 id 兜底：build 图标 + 中性色 + 直接展示后端 name（§5.2）。 */
    private val neutralFallback = Color(0xFF8A949E)

    fun of(id: String): RuntimeIdentity = table[id] ?: RuntimeIdentity(
        id = id,
        displayName = id.ifBlank { "agent" },
        icon = Icons.Rounded.Build,
        color = neutralFallback,
    )
}


/**
 * 新建会话时默认选中的 Agent：第一个**装了**的。
 *
 * 不能直接取 `first()`——列表顺序来自 daemon 注册顺序，第一个很可能是没装的那个，
 * 用户一进来就选中一个发不出去的 Agent。一个都没装时返回 null，让发送时的 daemon
 * 错误去解释原因。
 */
internal fun defaultAgentId(agents: List<AgentDto>): String? =
    agents.firstOrNull { it.available }?.id

/** The same saved mode has different execution semantics in each runtime. */
internal fun permissionModeOptions(
    runtime: String?,
    bypassAllowed: Boolean = true,
): List<Pair<String, String>> {
    val options = buildPermissionModeOptions(runtime)
    return if (bypassAllowed) options else options.filter { (mode, _) -> mode != "bypass" }
}

/** Map legacy wire values (`ask`, `acceptEdits`, etc.) onto the 3-tier model. */
internal fun normalizePermissionMode(mode: String?): String = when (mode) {
    "readOnly", "plan" -> "readOnly"
    "bypass", "bypassPermissions" -> "bypass"
    "auto", "ask", "acceptEdits", "default" -> "auto"
    else -> "auto"
}

/** A server-strict daemon silently downgrades bypass; mirror that in the UI. */
internal fun clampPermissionMode(mode: String, bypassAllowed: Boolean): String {
    val normalized = normalizePermissionMode(mode)
    return if (!bypassAllowed && normalized == "bypass") "auto" else normalized
}

internal fun permissionModeLabel(mode: String): String = when (mode) {
    "readOnly", "plan" -> "Read-only"
    "auto", "ask", "acceptEdits", "default" -> "Auto"
    "bypass", "bypassPermissions" -> "Bypass"
    else -> mode
}

private fun buildPermissionModeOptions(runtime: String?): List<Pair<String, String>> = when (runtime) {
    "codex" -> listOf(
        "readOnly" to "只读分析与查代码，禁止改文件与执行写命令",
        "auto" to "常规开发、联网与常用 MCP 自动放行；高危/不可逆命令仍需审批",
        "bypass" to "关闭沙箱并跳过全部工具审批（高风险）",
    )
    "deepseek" -> listOf(
        "readOnly" to "只读沙箱；可分析代码与联网查询，禁止写入与写命令",
        "auto" to "工作区读写、常规命令与常用 MCP 自动放行；高危命令仍需审批",
        "bypass" to "关闭沙箱并跳过全部工具审批（高风险）",
    )
    "antigravity" -> listOf(
        "readOnly" to "仅只读分析、检索与联网；禁止修改文件与执行写命令",
        "auto" to "常规编辑、开发命令、联网与常用 MCP 自动放行；高危命令仍需审批",
        "bypass" to "自动放行全部工具审批（高风险）",
    )
    "claude" -> listOf(
        "readOnly" to "只读分析与规划；禁止修改文件与执行写命令",
        "auto" to "编辑、常规命令、联网与常用 MCP 自动放行；高危命令仍需审批",
        "bypass" to "全部工具直接放行（高风险）",
    )
    "builtin" -> listOf(
        "readOnly" to "只读模式；不挂载写工具，禁止改文件与执行写命令",
        "auto" to "工作区内读写、常规命令、联网与常用 MCP 自动放行；高危命令仍需审批",
        "bypass" to "全路径读写且跳过全部审批（极高风险）",
    )
    else -> listOf(
        "readOnly" to "只读分析与规划；禁止修改文件与执行写命令",
        "auto" to "常规开发、测试、联网与常用 MCP 自动放行；仅高危/不可逆命令需审批",
        "bypass" to "跳过全部工具审批（高风险）",
    )
}
