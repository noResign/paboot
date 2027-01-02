import Combine
import Foundation
import PabootProtocol

/// Owns composer image attachments and on-device voice transcription state.
@MainActor
final class ChatMediaController {
    struct State {
        var attachments: [ChatAttachmentDraft] = []
        /// Voice transcription in flight: composer disables the mic meanwhile.
        var transcribing = false
    }

    @Published private(set) var state = State()

    private let repository: any ChatRepositoryProtocol
    private let asrRepository: any AsrRepositoryProtocol

    init(
        repository: any ChatRepositoryProtocol,
        asrRepository: any AsrRepositoryProtocol
    ) {
        self.repository = repository
        self.asrRepository = asrRepository
    }

    var isUploading: Bool {
        state.attachments.contains(where: \.uploading)
    }

    var uploadedAttachmentIds: [String] {
        state.attachments.compactMap(\.remoteId)
    }

    func attachImage(_ imageData: Data, contentType: String, previewData: Data) {
        guard state.attachments.count < 8 else { return }
        let localId = UUID().uuidString
        state.attachments.append(
            ChatAttachmentDraft(
                id: localId,
                previewData: previewData,
                uploading: true
            )
        )
        Task { [weak self, repository] in
            do {
                let dto = try await repository.uploadAttachment(
                    data: imageData,
                    contentType: contentType
                )
                guard let self, let index = self.state.attachments.firstIndex(where: { $0.id == localId }) else {
                    return
                }
                self.state.attachments[index].remoteId = dto.id
                self.state.attachments[index].uploading = false
            } catch {
                guard let self, let index = self.state.attachments.firstIndex(where: { $0.id == localId }) else {
                    return
                }
                self.state.attachments[index].uploading = false
                self.state.attachments[index].error = error.localizedDescription
            }
        }
    }

    func removeAttachment(id: String) {
        state.attachments.removeAll { $0.id == id }
    }

    func clearAttachments() {
        guard !state.attachments.isEmpty else { return }
        state.attachments = []
    }

    func attachmentData(id: String) async -> Data? {
        try? await repository.attachmentData(id: id)
    }

    /// Voice → text only. The caller appends the result to the composer; this
    /// never sends a message on the user's behalf.
    func transcribeAudio(_ data: Data) async throws -> String {
        state.transcribing = true
        defer { state.transcribing = false }
        return try await asrRepository.transcribeAudio(data)
    }
}
