package com.noresign.paboot.ui

import com.noresign.paboot.network.daemon.dto.WorkspaceDto

/**
 * 工作区身份的两个轴，页面只应通过这里判断：
 * - 删除语义：[isBuiltinSpace]，看 `builtinKey`；激活状态对所有空间都适用。
 * - 个人空间语义（名称 / 欢迎页 / 隐藏目录与知识卡片）：[isPersonalSpace]，看 `family`。
 */
fun WorkspaceDto.isBuiltinSpace(): Boolean = !builtinKey.isNullOrEmpty() || isBuiltin

fun WorkspaceDto.isPersonalSpace(): Boolean = family == "life"
