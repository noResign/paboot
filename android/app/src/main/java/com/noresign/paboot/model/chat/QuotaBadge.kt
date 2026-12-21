package com.noresign.paboot.model.chat

import com.noresign.paboot.network.daemon.dto.QuotaWindowDto
import com.noresign.paboot.network.daemon.dto.RuntimeQuotaDto
import java.util.Locale
import kotlin.math.roundToInt

/**
 * 模型选择浮层里那行订阅额度摘要（与桌面端 `quotaBadge` 一致）。
 *
 * 只有订阅套餐（`billing == "subscription"` 且 `supported`）才有内容：自己填 API key 的
 * runtime 按 token 计费、没有滚动窗口，这里返回 null，界面就不占位。
 */
data class QuotaBadge(
    /** `5 小时 剩 61% · 每周 剩 86%` */
    val text: String,
    /** 展开/长按看到的细节：套餐名 + 每个窗口的已用/剩余/重置时间。 */
    val detail: String,
)

fun runtimeQuotaBadge(quota: RuntimeQuotaDto?, now: Long = System.currentTimeMillis()): QuotaBadge? {
    if (quota == null || quota.billing != "subscription" || !quota.supported) return null
    val windows = quota.windows.filter {
        it.utilization.isFinite() && (it.label.isNotBlank() || it.id.isNotBlank())
    }
    if (windows.isEmpty()) return null

    val text = windows.joinToString(" · ") { "${windowLabel(it)} 剩 ${quotaRemainingPercent(it)}%" }
    val detail = buildList {
        quota.planType?.takeIf { it.isNotBlank() }?.let { add("套餐 $it") }
        windows.forEach { window ->
            val reset = resetCountdown(window.resetsAt, now)
            add(
                buildString {
                    append("${windowLabel(window)}：已用 ${formatPercent(window.utilization)}%")
                    append(" · 剩 ${quotaRemainingPercent(window)}%")
                    if (reset.isNotEmpty()) append(" · $reset")
                },
            )
        }
    }.joinToString("\n")
    return QuotaBadge(text = text, detail = detail)
}

/** 窗口剩余百分比（0–100）。 */
fun quotaRemainingPercent(window: QuotaWindowDto): Int =
    (100.0 - window.utilization).roundToInt().coerceIn(0, 100)

/** 设置页展示：某 runtime 无滚动额度时的简短中文说明。 */
fun quotaUnavailableLabel(quota: RuntimeQuotaDto?, failedCode: Int? = null): String {
    if (quota == null) {
        return if (failedCode == 404) "当前 daemon 暂不支持额度查询" else "额度查询失败"
    }
    if (quota.reason == "custom_provider") return "自定义中转（按量计费）"
    if (quota.reason == "custom_model") return "自定义模型（按量计费）"
    if (quota.billing == "api_key") return "API Key 计费（无滚动额度）"
    return when (quota.reason) {
        "not_logged_in" -> "未登录订阅账号"
        "token_expired" -> "订阅凭据已过期"
        "disabled" -> "已关闭非对话流量"
        "fetch_failed" -> "额度获取失败"
        "no_data" -> "暂无额度数据"
        else -> "不支持订阅额度"
    }
}

private fun windowLabel(window: QuotaWindowDto): String =
    window.label.ifBlank { window.id.ifBlank { "额度" } }

private fun formatPercent(value: Double): String =
    if (value % 1.0 == 0.0) value.roundToInt().toString() else String.format(Locale.US, "%.1f", value)

/** `2 小时后重置` / `3 天后重置`；runtime 没给重置时间时为空串。 */
fun resetCountdown(resetsAt: Long?, now: Long = System.currentTimeMillis()): String {
    val at = resetsAt ?: return ""
    val delta = at - now
    if (delta <= 0) return "即将重置"
    val minutes = (delta / 60_000.0).roundToInt()
    if (minutes < 1) return "即将重置"
    if (minutes < 60) return "${minutes} 分钟后重置"
    val hours = (minutes / 60.0).roundToInt()
    if (hours < 48) return "${hours} 小时后重置"
    return "${(hours / 24.0).roundToInt()} 天后重置"
}
