package com.noresign.paboot.viewmodel.chat

import com.noresign.paboot.data.local.SettingsStore
import com.noresign.paboot.data.repository.AgentRepository
import com.noresign.paboot.data.repository.AsrRepository
import com.noresign.paboot.data.repository.AttachmentRepository
import com.noresign.paboot.data.repository.ChatRepository
import com.noresign.paboot.data.repository.MetaRepository
import com.noresign.paboot.data.repository.QuickPromptRepository
import com.noresign.paboot.data.repository.SessionRepository
import com.noresign.paboot.data.repository.WorkspaceRepository
import javax.inject.Inject
import javax.inject.Singleton

/** 聚合聊天页所需的全部仓库依赖，避免 `ChatViewModel` 构造参数膨胀。 */
@Singleton
class ChatDependencies @Inject constructor(
    val chatRepository: ChatRepository,
    val agentRepository: AgentRepository,
    val sessionRepository: SessionRepository,
    val quickPromptRepository: QuickPromptRepository,
    val metaRepository: MetaRepository,
    val workspaceRepository: WorkspaceRepository,
    val attachmentRepository: AttachmentRepository,
    val asrRepository: AsrRepository,
    val settingsStore: SettingsStore,
)
