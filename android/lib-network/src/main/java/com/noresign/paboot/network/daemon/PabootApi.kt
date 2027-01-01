package com.noresign.paboot.network.daemon

import com.noresign.paboot.network.daemon.dto.AgentModelsResponse
import com.noresign.paboot.network.daemon.dto.AgentProfileDetailResponse
import com.noresign.paboot.network.daemon.dto.AgentProfileRequest
import com.noresign.paboot.network.daemon.dto.AgentProfilesResponse
import com.noresign.paboot.network.daemon.dto.AgentsResponse
import com.noresign.paboot.network.daemon.dto.RuntimeQuotaResponse
import com.noresign.paboot.network.daemon.dto.SessionAgentsResponse
import com.noresign.paboot.network.daemon.dto.AttachmentDto
import com.noresign.paboot.network.daemon.dto.ChangesResponse
import com.noresign.paboot.network.daemon.dto.DiffResponse
import com.noresign.paboot.network.daemon.dto.ConfigResponse
import com.noresign.paboot.network.daemon.dto.ConfigUpdateResponse
import com.noresign.paboot.network.daemon.dto.CreateSessionOverviewItemRequest
import com.noresign.paboot.network.daemon.dto.CreateWorkspaceRequest
import com.noresign.paboot.network.daemon.dto.OrganizeSessionOverviewResponse
import com.noresign.paboot.network.daemon.dto.SessionOverviewDeleteResponse
import com.noresign.paboot.network.daemon.dto.SessionOverviewItemMutationResponse
import com.noresign.paboot.network.daemon.dto.SessionOverviewResponse
import com.noresign.paboot.network.daemon.dto.UpdateSessionOverviewItemRequest
import com.noresign.paboot.network.daemon.dto.DirectoriesResponse
import com.noresign.paboot.network.daemon.dto.BatchRunEventsRequest
import com.noresign.paboot.network.daemon.dto.BatchRunEventsResponse
import com.noresign.paboot.network.daemon.dto.EventsResponse
import com.noresign.paboot.network.daemon.dto.FileContentDto
import com.noresign.paboot.network.daemon.dto.FilesResponse
import com.noresign.paboot.network.daemon.dto.HealthResponse
import com.noresign.paboot.network.daemon.dto.KnowledgeDocResponse
import com.noresign.paboot.network.daemon.dto.KnowledgeDocsResponse
import com.noresign.paboot.network.daemon.dto.KnowledgeVerifyRequest
import com.noresign.paboot.network.daemon.dto.KnowledgeVerifyResponse
import com.noresign.paboot.network.daemon.dto.McpServerRequest
import com.noresign.paboot.network.daemon.dto.McpServerResponse
import com.noresign.paboot.network.daemon.dto.McpServersResponse
import com.noresign.paboot.network.daemon.dto.McpServerTestResponse
import com.noresign.paboot.network.daemon.dto.RuntimeSkillsResponse
import com.noresign.paboot.network.daemon.dto.SkillResponse
import com.noresign.paboot.network.daemon.dto.SkillRuntimesRequest
import com.noresign.paboot.network.daemon.dto.SkillRuntimesResponse
import com.noresign.paboot.network.daemon.dto.SkillsResponse
import com.noresign.paboot.network.daemon.dto.UpsertSkillRequest
import com.noresign.paboot.network.daemon.dto.CreateMemoryItemRequest
import com.noresign.paboot.network.daemon.dto.MemoryBriefDto
import com.noresign.paboot.network.daemon.dto.MemoryEpisodesResponse
import com.noresign.paboot.network.daemon.dto.MemoryItemResponse
import com.noresign.paboot.network.daemon.dto.MemoryItemsResponse
import com.noresign.paboot.network.daemon.dto.MemorySearchResponse
import com.noresign.paboot.network.daemon.dto.MemorySessionModeRequest
import com.noresign.paboot.network.daemon.dto.MemorySessionModeResponse
import com.noresign.paboot.network.daemon.dto.MemoryStatusDto
import com.noresign.paboot.network.daemon.dto.UpdateMemoryItemRequest
import com.noresign.paboot.network.daemon.dto.WorkspaceMemoryDto
import com.noresign.paboot.network.daemon.dto.OkResponse
import com.noresign.paboot.network.daemon.dto.ProviderResponse
import com.noresign.paboot.network.daemon.dto.ProviderTestResponse
import com.noresign.paboot.network.daemon.dto.ProvidersResponse
import com.noresign.paboot.network.daemon.dto.PermissionDecisionRequest
import com.noresign.paboot.network.daemon.dto.RenameRequest
import com.noresign.paboot.network.daemon.dto.RenameResponse
import com.noresign.paboot.network.daemon.dto.RunsResponse
import com.noresign.paboot.network.daemon.dto.DeletedScheduledTaskResponse
import com.noresign.paboot.network.daemon.dto.RunNowResponse
import com.noresign.paboot.network.daemon.dto.ScheduledTaskDetailResponse
import com.noresign.paboot.network.daemon.dto.ScheduledTaskResponse
import com.noresign.paboot.network.daemon.dto.ScheduledTasksResponse
import com.noresign.paboot.network.daemon.dto.SessionDetailResponse
import com.noresign.paboot.network.daemon.dto.SessionMessagesPageResponse
import com.noresign.paboot.network.daemon.dto.SessionPermissionsResponse
import com.noresign.paboot.network.daemon.dto.SessionResponse
import com.noresign.paboot.network.daemon.dto.SessionsResponse
import com.noresign.paboot.network.daemon.dto.TaskConfigSessionResponse
import com.noresign.paboot.network.daemon.dto.TodoResponse
import com.noresign.paboot.network.daemon.dto.TodoTagsResponse
import com.noresign.paboot.network.daemon.dto.TodosResponse
import com.noresign.paboot.network.daemon.dto.UpdateSessionModelRequest
import com.noresign.paboot.network.daemon.dto.UpdateConfigRequest
import com.noresign.paboot.network.daemon.dto.UpdateSessionPermissionsRequest
import com.noresign.paboot.network.daemon.dto.UpdateWorkspaceInstructionsRequest
import com.noresign.paboot.network.daemon.dto.UpdateWorkspaceRequest
import com.noresign.paboot.network.daemon.dto.ApplyWorkspaceTemplateRequest
import com.noresign.paboot.network.daemon.dto.ApplyWorkspaceTemplateResponse
import com.noresign.paboot.network.daemon.dto.ResetWorkspaceTemplateRequest
import com.noresign.paboot.network.daemon.dto.ResetWorkspaceTemplateResponse
import com.noresign.paboot.network.daemon.dto.SpaceTemplatesResponse
import com.noresign.paboot.network.daemon.dto.WorkspaceDirsRequest
import com.noresign.paboot.network.daemon.dto.WorkspaceDirsResponse
import com.noresign.paboot.network.daemon.dto.WorkspaceInstructionsDto
import com.noresign.paboot.network.daemon.dto.WorkspaceResponse
import com.noresign.paboot.network.daemon.dto.WorkspaceShortcutsResponse
import com.noresign.paboot.network.daemon.dto.CreateQuickPromptRequest
import com.noresign.paboot.network.daemon.dto.CreateSessionRequest
import com.noresign.paboot.network.daemon.dto.CreateSessionResponse
import com.noresign.paboot.network.daemon.dto.CreateTurnRequest
import com.noresign.paboot.network.daemon.dto.QuickPromptResponse
import com.noresign.paboot.network.daemon.dto.QuickPromptsResponse
import com.noresign.paboot.network.daemon.dto.TurnDispatchDto
import com.noresign.paboot.network.daemon.dto.UpdateQuickPromptRequest
import com.noresign.paboot.network.daemon.dto.WorkspacesResponse
import kotlinx.serialization.json.JsonObject
import okhttp3.RequestBody
import okhttp3.ResponseBody
import retrofit2.http.Body
import retrofit2.http.DELETE
import retrofit2.http.GET
import retrofit2.http.HTTP
import retrofit2.http.Header
import retrofit2.http.PATCH
import retrofit2.http.POST
import retrofit2.http.PUT
import retrofit2.http.Path
import retrofit2.http.Query
import retrofit2.http.Streaming

interface PabootApi {

    @GET("api/health")
    suspend fun health(): HealthResponse

    @GET("api/sessions")
    suspend fun sessions(@Query("workspaceId") workspaceId: String? = null): SessionsResponse

    @POST("api/sessions")
    suspend fun createSession(@Body body: CreateSessionRequest): CreateSessionResponse

    @GET("api/sessions/{id}")
    suspend fun session(
        @Path("id") id: String,
        @Query("limit") limit: Int? = null,
    ): SessionDetailResponse

    @GET("api/sessions/{id}/messages")
    suspend fun sessionMessages(
        @Path("id") id: String,
        @Query("beforeSeq") beforeSeq: Long? = null,
        @Query("limit") limit: Int? = null,
    ): SessionMessagesPageResponse

    @POST("api/sessions/{id}/turns")
    suspend fun createTurn(
        @Path("id") id: String,
        @Body body: CreateTurnRequest,
    ): TurnDispatchDto

    @POST("api/sessions/{id}/cancel")
    suspend fun cancelSession(@Path("id") id: String): OkResponse

    @PATCH("api/sessions/{id}")
    suspend fun renameSession(@Path("id") id: String, @Body body: RenameRequest): RenameResponse

    @PATCH("api/sessions/{id}/model")
    suspend fun updateSessionModel(
        @Path("id") id: String,
        @Body body: UpdateSessionModelRequest,
    ): SessionResponse

    @POST("api/sessions/{id}/clear-history")
    suspend fun clearSessionHistory(@Path("id") id: String): OkResponse

    @GET("api/sessions/{id}/overview")
    suspend fun sessionOverview(@Path("id") id: String): SessionOverviewResponse

    @POST("api/sessions/{id}/overview/items")
    suspend fun addSessionOverviewItem(
        @Path("id") id: String,
        @Body body: CreateSessionOverviewItemRequest,
    ): SessionOverviewItemMutationResponse

    @PATCH("api/sessions/{id}/overview/items/{itemId}")
    suspend fun updateSessionOverviewItem(
        @Path("id") id: String,
        @Path("itemId") itemId: String,
        @Body body: UpdateSessionOverviewItemRequest,
    ): SessionOverviewItemMutationResponse

    @DELETE("api/sessions/{id}/overview/items/{itemId}")
    suspend fun deleteSessionOverviewItem(
        @Path("id") id: String,
        @Path("itemId") itemId: String,
    ): SessionOverviewDeleteResponse

    @POST("api/sessions/{id}/overview/organize")
    suspend fun organizeSessionOverview(@Path("id") id: String): OrganizeSessionOverviewResponse

    @DELETE("api/sessions/{id}")
    suspend fun deleteSession(@Path("id") id: String): OkResponse

    @GET("api/agents")
    suspend fun agents(): AgentsResponse

    @GET("api/agents/{id}/models")
    suspend fun agentModels(@Path("id") id: String): AgentModelsResponse

    /** 订阅额度（只有订阅套餐的 runtime 才有数值，其余答 `supported=false`）。 */
    @GET("api/agents/{id}/quota")
    suspend fun agentQuota(
        @Path("id") id: String,
        @Query("refresh") refresh: Int? = null,
    ): RuntimeQuotaResponse

    // ── 会话里的 agent（可复用的助手定义）──────────────────────────
    //
    // 与上面 api/agents（runtime 插件清单）不同：这里管的是「房间里干活的那个助手」。

    @GET("api/workspaces/{id}/agents")
    suspend fun workspaceAgents(
        @Path("id") workspaceId: String,
        @Query("includeDisabled") includeDisabled: String? = null,
    ): AgentProfilesResponse

    @POST("api/workspaces/{id}/agents")
    suspend fun createAgentProfile(
        @Path("id") workspaceId: String,
        @Body body: AgentProfileRequest,
    ): AgentProfileDetailResponse

    @GET("api/agent-profiles/{id}")
    suspend fun agentProfile(@Path("id") id: String): AgentProfileDetailResponse

    @PATCH("api/agent-profiles/{id}")
    suspend fun updateAgentProfile(
        @Path("id") id: String,
        @Body body: AgentProfileRequest,
    ): AgentProfileDetailResponse

    /** 需要显式发送 `null`（例如清空 `historyRetentionDays` 回到永久保留）时用原始 JsonObject。 */
    @PATCH("api/agent-profiles/{id}")
    suspend fun updateAgentProfilePatch(
        @Path("id") id: String,
        @Body body: JsonObject,
    ): AgentProfileDetailResponse

    @DELETE("api/agent-profiles/{id}")
    suspend fun deleteAgentProfile(@Path("id") id: String): OkResponse

    @GET("api/sessions/{id}/agents")
    suspend fun sessionAgents(@Path("id") id: String): SessionAgentsResponse

    @POST("api/sessions/{id}/agents")
    suspend fun addSessionAgent(@Path("id") id: String, @Body body: JsonObject): OkResponse

    @DELETE("api/sessions/{id}/agents/{agentId}")
    suspend fun removeSessionAgent(
        @Path("id") id: String,
        @Path("agentId") agentId: String,
    ): OkResponse

    @POST("api/sessions/{id}/agents/{agentId}/reset-context")
    suspend fun resetAgentContext(
        @Path("id") id: String,
        @Path("agentId") agentId: String,
    ): OkResponse

    @GET("api/providers")
    suspend fun providers(): ProvidersResponse

    @POST("api/providers")
    suspend fun createProvider(@Body body: JsonObject): ProviderResponse

    @PATCH("api/providers/{id}")
    suspend fun updateProvider(@Path("id") id: String, @Body body: JsonObject): ProviderResponse

    @DELETE("api/providers/{id}")
    suspend fun deleteProvider(@Path("id") id: String): OkResponse

    @POST("api/providers/{id}/test")
    suspend fun testProvider(@Path("id") id: String): ProviderTestResponse

    @POST("api/providers/{id}/models/refresh")
    suspend fun refreshProviderModels(@Path("id") id: String): ProviderResponse

    // ── MCP server（用户自定义，stdio 或远程）──────────────────────

    @GET("api/mcp-servers")
    suspend fun mcpServers(): McpServersResponse

    @GET("api/mcp-servers/{id}")
    suspend fun mcpServer(@Path("id") id: String): McpServerResponse

    @POST("api/mcp-servers")
    suspend fun createMcpServer(@Body body: McpServerRequest): McpServerResponse

    @PATCH("api/mcp-servers/{id}")
    suspend fun updateMcpServer(@Path("id") id: String, @Body body: McpServerRequest): McpServerResponse

    @DELETE("api/mcp-servers/{id}")
    suspend fun deleteMcpServer(@Path("id") id: String): OkResponse

    @POST("api/mcp-servers/{id}/test")
    suspend fun testMcpServer(@Path("id") id: String): McpServerTestResponse

    // ── 技能（全局 + 按工作区）─────────────────────────────────────

    @GET("api/skills")
    suspend fun skills(): SkillsResponse

    @GET("api/skills/{id}")
    suspend fun skill(@Path("id") id: String): SkillResponse

    @PUT("api/skills/{id}")
    suspend fun upsertSkill(@Path("id") id: String, @Body body: UpsertSkillRequest): SkillResponse

    @DELETE("api/skills/{id}")
    suspend fun deleteSkill(@Path("id") id: String): OkResponse

    @PUT("api/skills/{id}/runtimes")
    suspend fun setSkillRuntimes(
        @Path("id") id: String,
        @Body body: SkillRuntimesRequest,
    ): SkillRuntimesResponse

    @GET("api/workspaces/{id}/skills")
    suspend fun workspaceSkills(@Path("id") workspaceId: String): SkillsResponse

    @GET("api/workspaces/{id}/skills/{sid}")
    suspend fun workspaceSkill(@Path("id") workspaceId: String, @Path("sid") id: String): SkillResponse

    @PUT("api/workspaces/{id}/skills/{sid}")
    suspend fun upsertWorkspaceSkill(
        @Path("id") workspaceId: String,
        @Path("sid") id: String,
        @Body body: UpsertSkillRequest,
    ): SkillResponse

    @DELETE("api/workspaces/{id}/skills/{sid}")
    suspend fun deleteWorkspaceSkill(@Path("id") workspaceId: String, @Path("sid") id: String): OkResponse

    @PUT("api/workspaces/{id}/skills/{sid}/runtimes")
    suspend fun setWorkspaceSkillRuntimes(
        @Path("id") workspaceId: String,
        @Path("sid") id: String,
        @Body body: SkillRuntimesRequest,
    ): SkillRuntimesResponse

    // ── runtime 目录里已有的技能（扫描 + 删除）──────────────────────

    @GET("api/runtime-skills")
    suspend fun runtimeSkills(): RuntimeSkillsResponse

    @DELETE("api/runtime-skills/{runtime}/{id}")
    suspend fun deleteRuntimeSkill(@Path("runtime") runtime: String, @Path("id") id: String): OkResponse

    @GET("api/workspaces/{id}/runtime-skills")
    suspend fun workspaceRuntimeSkills(@Path("id") workspaceId: String): RuntimeSkillsResponse

    @DELETE("api/workspaces/{id}/runtime-skills/{runtime}/{sid}")
    suspend fun deleteWorkspaceRuntimeSkill(
        @Path("id") workspaceId: String,
        @Path("runtime") runtime: String,
        @Path("sid") id: String,
    ): OkResponse

    // ── zip 导入 ────────────────────────────────────────────────────

    @POST("api/skills/import")
    suspend fun importSkill(
        @Query("id") id: String? = null,
        @Query("overwrite") overwrite: String? = null,
        @Body body: okhttp3.RequestBody,
    ): SkillResponse

    @POST("api/workspaces/{id}/skills/import")
    suspend fun importWorkspaceSkill(
        @Path("id") workspaceId: String,
        @Query("id") id: String? = null,
        @Query("overwrite") overwrite: String? = null,
        @Body body: okhttp3.RequestBody,
    ): SkillResponse

    @GET("api/runs")
    suspend fun runs(@Query("workspaceId") workspaceId: String? = null): RunsResponse

    @POST("api/runs/{id}/cancel")
    suspend fun cancelRun(@Path("id") id: String): OkResponse

    @GET("api/runs/{id}/events")
    suspend fun runEvents(@Path("id") id: String, @Query("after") after: Long? = null): EventsResponse

    @POST("api/runs/events/batch")
    suspend fun runEventsBatch(@Body body: BatchRunEventsRequest): BatchRunEventsResponse

    @POST("api/permissions/{id}/decision")
    suspend fun decidePermission(
        @Path("id") id: String,
        @Body body: PermissionDecisionRequest,
    ): OkResponse

    // ---- Workspace / Config ----

    @POST("api/attachments")
    suspend fun uploadAttachment(
        @Header("Content-Type") contentType: String,
        @Body body: RequestBody,
    ): AttachmentDto

    @Streaming
    @GET("api/attachments/{id}")
    suspend fun attachment(@Path("id") id: String): ResponseBody

    @GET("api/space-templates")
    suspend fun spaceTemplates(): SpaceTemplatesResponse

    @GET("api/workspaces")
    suspend fun workspaces(): WorkspacesResponse

    @POST("api/workspaces")
    suspend fun createWorkspace(@Body body: CreateWorkspaceRequest): WorkspaceResponse

    @PUT("api/workspaces/{id}/template")
    suspend fun applyWorkspaceTemplate(
        @Path("id") id: String,
        @Body body: ApplyWorkspaceTemplateRequest,
    ): ApplyWorkspaceTemplateResponse

    @POST("api/workspaces/{id}/template/reset")
    suspend fun resetWorkspaceTemplate(
        @Path("id") id: String,
        @Body body: ResetWorkspaceTemplateRequest = ResetWorkspaceTemplateRequest(),
    ): ResetWorkspaceTemplateResponse

    @PATCH("api/workspaces/{id}")
    suspend fun updateWorkspace(@Path("id") id: String, @Body body: UpdateWorkspaceRequest): WorkspaceResponse

    @GET("api/workspaces/{id}/instructions")
    suspend fun workspaceInstructions(@Path("id") id: String): WorkspaceInstructionsDto

    @PUT("api/workspaces/{id}/instructions")
    suspend fun updateWorkspaceInstructions(
        @Path("id") id: String,
        @Body body: UpdateWorkspaceInstructionsRequest,
    ): WorkspaceInstructionsDto

    @DELETE("api/workspaces/{id}")
    suspend fun deleteWorkspace(@Path("id") id: String, @Query("cascade") cascade: Boolean? = null): OkResponse

    @GET("api/fs/directories")
    suspend fun directories(
        @Query("path") path: String? = null,
        @Query("showHidden") showHidden: Boolean? = null,
    ): DirectoriesResponse

    /** 给工作区添加一个额外可达目录（附加目录）。 */
    @POST("api/workspaces/{id}/dirs")
    suspend fun addWorkspaceDir(
        @Path("id") id: String,
        @Body body: WorkspaceDirsRequest,
    ): WorkspaceDirsResponse

    // Retrofit 的 @DELETE 不允许带 body，故用 @HTTP。
    @HTTP(method = "DELETE", path = "api/workspaces/{id}/dirs", hasBody = true)
    suspend fun removeWorkspaceDir(
        @Path("id") id: String,
        @Body body: WorkspaceDirsRequest,
    ): WorkspaceDirsResponse

    /** 文件 Tab 的浏览书签：只多一个 tab，不授予 agent 权限。 */
    @POST("api/workspaces/{id}/shortcuts")
    suspend fun addWorkspaceShortcut(
        @Path("id") id: String,
        @Body body: WorkspaceDirsRequest,
    ): WorkspaceShortcutsResponse

    @HTTP(method = "DELETE", path = "api/workspaces/{id}/shortcuts", hasBody = true)
    suspend fun removeWorkspaceShortcut(
        @Path("id") id: String,
        @Body body: WorkspaceDirsRequest,
    ): WorkspaceShortcutsResponse

    /** `root` 省略时用工作区主目录；给了就能浏览工作区之外的目录。 */
    @GET("api/changes")
    suspend fun changes(
        @Query("workspaceId") workspaceId: String? = null,
        @Query("root") root: String? = null,
    ): ChangesResponse

    @GET("api/changes/diff")
    suspend fun changeDiff(
        @Query("workspaceId") workspaceId: String? = null,
        @Query("root") root: String? = null,
        @Query("path") path: String,
    ): DiffResponse

    @GET("api/files")
    suspend fun files(
        @Query("workspaceId") workspaceId: String? = null,
        @Query("root") root: String? = null,
        @Query("path") path: String? = null,
        @Query("cursor") cursor: String? = null,
        @Query("limit") limit: Int? = null,
        @Query("showHidden") showHidden: Boolean? = null,
        @Query("showIgnored") showIgnored: Boolean? = null,
    ): FilesResponse

    @GET("api/files/content")
    suspend fun fileContent(
        @Query("workspaceId") workspaceId: String? = null,
        @Query("root") root: String? = null,
        @Query("path") path: String,
    ): FileContentDto

    @GET("api/config")
    suspend fun config(): ConfigResponse

    @PATCH("api/config")
    suspend fun updateConfig(@Body body: UpdateConfigRequest): ConfigUpdateResponse

    // ---- Session permissions ----

    @GET("api/sessions/{id}/permissions")
    suspend fun sessionPermissions(@Path("id") id: String): SessionPermissionsResponse

    @PATCH("api/sessions/{id}/permissions")
    suspend fun updateSessionPermissions(
        @Path("id") id: String,
        @Body body: UpdateSessionPermissionsRequest,
    ): OkResponse

    @DELETE("api/sessions/{id}/permissions/grants/{toolName}")
    suspend fun deletePermissionGrant(
        @Path("id") id: String,
        @Path("toolName") toolName: String,
    ): OkResponse

    @DELETE("api/sessions/{id}/permissions/grants")
    suspend fun deletePermissionGrants(@Path("id") id: String): OkResponse

    // ---- Scheduled tasks ----

    @GET("api/scheduled-tasks")
    suspend fun scheduledTasks(
        @Query("workspaceId") workspaceId: String? = null,
        @Query("sessionId") sessionId: String? = null,
    ): ScheduledTasksResponse

    @GET("api/scheduled-tasks/{id}")
    suspend fun scheduledTask(@Path("id") id: String): ScheduledTaskDetailResponse

    @POST("api/scheduled-tasks")
    suspend fun createScheduledTask(@Body body: JsonObject): ScheduledTaskResponse

    @PATCH("api/scheduled-tasks/{id}")
    suspend fun updateScheduledTask(@Path("id") id: String, @Body body: JsonObject): ScheduledTaskResponse

    @DELETE("api/scheduled-tasks/{id}")
    suspend fun deleteScheduledTask(@Path("id") id: String): DeletedScheduledTaskResponse

    @POST("api/scheduled-tasks/{id}/run-now")
    suspend fun runScheduledTaskNow(@Path("id") id: String): RunNowResponse

    @POST("api/scheduled-tasks/config-session")
    suspend fun startTaskConfigSession(@Body body: JsonObject): TaskConfigSessionResponse

    // ---- Global todos ----

    @GET("api/todos")
    suspend fun todos(
        @Query("status") status: String? = null,
        @Query("workspaceId") workspaceId: String? = null,
        @Query("source") source: String? = null,
        @Query("tag") tag: String? = null,
        @Query("priority") priority: String? = null,
    ): TodosResponse

    @GET("api/todos/tags")
    suspend fun todoTags(): TodoTagsResponse

    @POST("api/todos")
    suspend fun createTodo(@Body body: JsonObject): TodoResponse

    @PATCH("api/todos/{id}")
    suspend fun updateTodo(@Path("id") id: String, @Body body: JsonObject): TodoResponse

    @DELETE("api/todos/{id}")
    suspend fun deleteTodo(@Path("id") id: String): OkResponse

    @POST("api/todos/{id}/subtasks")
    suspend fun addTodoSubtask(@Path("id") id: String, @Body body: JsonObject): TodoResponse

    @PATCH("api/todos/{id}/subtasks/{subtaskId}")
    suspend fun updateTodoSubtask(
        @Path("id") id: String,
        @Path("subtaskId") subtaskId: String,
        @Body body: JsonObject,
    ): TodoResponse

    @DELETE("api/todos/{id}/subtasks/{subtaskId}")
    suspend fun deleteTodoSubtask(
        @Path("id") id: String,
        @Path("subtaskId") subtaskId: String,
    ): TodoResponse

    // ---- Knowledge (K0) ----

    @GET("api/workspaces/{id}/knowledge")
    suspend fun knowledge(
        @Path("id") id: String,
        @Query("status") status: String? = null,
        @Query("verified") verified: Boolean? = null,
        @Query("q") q: String? = null,
    ): KnowledgeDocsResponse

    @GET("api/workspaces/{id}/knowledge/{kid}")
    suspend fun knowledgeDoc(
        @Path("id") id: String,
        @Path("kid") kid: String,
    ): KnowledgeDocResponse

    @POST("api/workspaces/{id}/knowledge/{kid}/verify")
    suspend fun verifyKnowledgeDoc(
        @Path("id") id: String,
        @Path("kid") kid: String,
        @Body body: KnowledgeVerifyRequest,
    ): KnowledgeVerifyResponse

    // ---- Memory v2 ----

    @GET("api/memory/items")
    suspend fun memoryItems(
        @Query("scope") scope: String,
        @Query("status") status: String? = null,
    ): MemoryItemsResponse

    @POST("api/memory/items")
    suspend fun createMemoryItem(
        @Query("scope") scope: String,
        @Body body: CreateMemoryItemRequest,
    ): MemoryItemResponse

    @PATCH("api/memory/items/{id}")
    suspend fun updateMemoryItem(
        @Path("id") id: String,
        @Query("scope") scope: String,
        @Body body: UpdateMemoryItemRequest,
    ): MemoryItemResponse

    @DELETE("api/memory/items/{id}")
    suspend fun forgetMemoryItem(
        @Path("id") id: String,
        @Query("scope") scope: String,
    ): OkResponse

    @GET("api/memory/status")
    suspend fun memoryStatus(@Query("scope") scope: String): MemoryStatusDto

    @GET("api/memory/brief")
    suspend fun memoryBrief(
        @Query("scope") scope: String,
        @Query("agentId") agentId: String? = null,
    ): MemoryBriefDto

    @GET("api/memory/episodes")
    suspend fun memoryEpisodes(@Query("scope") scope: String): MemoryEpisodesResponse

    @GET("api/memory/search")
    suspend fun memorySearch(
        @Query("scope") scope: String,
        @Query("q") q: String,
    ): MemorySearchResponse

    @PATCH("api/memory/session")
    suspend fun setMemorySessionMode(@Body body: MemorySessionModeRequest): MemorySessionModeResponse

    @GET("api/workspaces/{id}/memory")
    suspend fun workspaceMemory(@Path("id") id: String): WorkspaceMemoryDto

    // ── 快捷输入（按会话或按 Bot）──────────────────────────────────

    @GET("api/quick-prompts")
    suspend fun quickPrompts(
        @Query("scopeType") scopeType: String,
        @Query("scopeId") scopeId: String,
    ): QuickPromptsResponse

    @POST("api/quick-prompts")
    suspend fun createQuickPrompt(@Body body: CreateQuickPromptRequest): QuickPromptResponse

    @PATCH("api/quick-prompts/{id}")
    suspend fun updateQuickPrompt(
        @Path("id") id: String,
        @Body body: UpdateQuickPromptRequest,
    ): QuickPromptResponse

    @DELETE("api/quick-prompts/{id}")
    suspend fun deleteQuickPrompt(@Path("id") id: String): OkResponse
}
