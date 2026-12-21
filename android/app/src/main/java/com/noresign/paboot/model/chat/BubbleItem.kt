package com.noresign.paboot.model.chat

/**
 * 气泡里按时间顺序排列的可见单元：正文片段与提问/提示卡。提问卡会阻塞 run，
 * 回答后模型在同一条消息里继续输出，所以正文必须留在卡片下方，不能全部排到卡片上面。
 */
sealed interface BubbleItem {
    data class Text(val text: String) : BubbleItem

    data class Question(val block: ContentBlock.Question) : BubbleItem

    data class Notice(val text: String) : BubbleItem
}
