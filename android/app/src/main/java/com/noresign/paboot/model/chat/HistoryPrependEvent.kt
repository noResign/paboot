package com.noresign.paboot.model.chat

/** 向上翻页成功把旧消息插入列表头部时发出，供消息列表保持滚动锚点。 */
data class HistoryPrependEvent(
    val nonce: Long = 0L,
    val addedCount: Int = 0,
)
