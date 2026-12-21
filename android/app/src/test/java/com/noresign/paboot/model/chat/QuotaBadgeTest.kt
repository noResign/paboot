package com.noresign.paboot.model.chat

import com.noresign.paboot.network.daemon.dto.QuotaWindowDto
import com.noresign.paboot.network.daemon.dto.RuntimeQuotaDto
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** 模型浮层那行订阅额度：只给订阅套餐显示，API key 登录不占位。 */
class QuotaBadgeTest {

    private val now = 1_700_000_000_000L

    private fun subscription(windows: List<QuotaWindowDto>) = RuntimeQuotaDto(
        runtime = "claude",
        billing = "subscription",
        supported = true,
        planType = "max",
        windows = windows,
    )

    @Test
    fun `shows the remaining share per window`() {
        val badge = runtimeQuotaBadge(
            subscription(
                listOf(
                    QuotaWindowDto(
                        id = "five_hour",
                        label = "5 小时",
                        utilization = 39.0,
                        resetsAt = now + 2 * 3_600_000,
                        windowMins = 300,
                    ),
                    QuotaWindowDto(
                        id = "seven_day",
                        label = "每周",
                        utilization = 14.0,
                        resetsAt = now + 72 * 3_600_000,
                        windowMins = 10_080,
                    ),
                ),
            ),
            now,
        )

        assertEquals("5 小时 剩 61% · 每周 剩 86%", badge?.text)
        assertEquals(
            "套餐 max\n5 小时：已用 39% · 剩 61% · 2 小时后重置\n每周：已用 14% · 剩 86% · 3 天后重置",
            badge?.detail,
        )
    }

    @Test
    fun `hides the badge for an API key login and for unsupported runtimes`() {
        assertNull(runtimeQuotaBadge(RuntimeQuotaDto(billing = "api_key", supported = false), now))
        assertNull(runtimeQuotaBadge(RuntimeQuotaDto(billing = "subscription", supported = false), now))
        assertNull(runtimeQuotaBadge(null, now))
    }

    @Test
    fun `names reset windows in minutes, hours and days`() {
        assertEquals("30 分钟后重置", resetCountdown(now + 30 * 60_000, now))
        assertEquals("5 小时后重置", resetCountdown(now + 5 * 3_600_000, now))
        assertEquals("3 天后重置", resetCountdown(now + 72 * 3_600_000, now))
        assertEquals("即将重置", resetCountdown(now + 10_000, now))
        assertEquals("即将重置", resetCountdown(now - 1_000, now))
        assertEquals("", resetCountdown(null, now))
    }

    @Test
    fun `explains unavailable quotas cleanly for settings screen`() {
        assertEquals(
            "API Key 计费（无滚动额度）",
            quotaUnavailableLabel(RuntimeQuotaDto(billing = "api_key", supported = false, reason = "api_key")),
        )
        assertEquals(
            "自定义中转（按量计费）",
            quotaUnavailableLabel(RuntimeQuotaDto(billing = "api_key", supported = false, reason = "custom_provider")),
        )
        assertEquals(
            "未登录订阅账号",
            quotaUnavailableLabel(RuntimeQuotaDto(billing = "none", supported = false, reason = "not_logged_in")),
        )
        assertEquals("当前 daemon 暂不支持额度查询", quotaUnavailableLabel(null, failedCode = 404))
    }
}
