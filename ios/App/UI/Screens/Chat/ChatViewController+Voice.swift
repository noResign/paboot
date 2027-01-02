import AVFoundation
import UIKit

extension ChatViewController {
    // MARK: - Voice input

    func beginVoice() {
        guard !isRecordingVoice, !viewModel.media.state.transcribing else { return }
        guard AsrKeyStore.isConfigured else {
            presentAsrError(.notConfigured)
            return
        }
        switch AVAudioApplication.shared.recordPermission {
        case .granted:
            startVoiceRecording()
        case .denied:
            presentMicPermissionAlert()
        case .undetermined:
            Task { [weak self] in
                let granted = await VoiceRecorder.requestPermission()
                guard let self else { return }
                if granted {
                    self.showVoiceToast("已授权，请再次按住说话")
                } else {
                    self.presentMicPermissionAlert()
                }
            }
        @unknown default:
            presentMicPermissionAlert()
        }
    }

    private func startVoiceRecording() {
        view.endEditing(true)
        do {
            try voiceRecorder.start()
            isRecordingVoice = true
            inputBar.setRecording(true)
            voiceOverlay.showListening()
        } catch {
            showVoiceToast("无法启动录音")
        }
    }

    func endVoice(cancelled: Bool) {
        guard isRecordingVoice else { return }
        isRecordingVoice = false
        inputBar.setRecording(false)
        if cancelled {
            voiceRecorder.cancel()
            voiceOverlay.hide()
            return
        }
        guard let data = voiceRecorder.stop() else {
            voiceOverlay.hide()
            showVoiceToast("没有识别到语音，请再说一次")
            return
        }
        voiceOverlay.showTranscribing()
        voiceTask?.cancel()
        voiceTask = Task { [weak self] in
            guard let self else { return }
            do {
                let text = try await self.viewModel.transcribeAudio(data)
                guard !Task.isCancelled else { return }
                self.voiceOverlay.hide()
                self.inputBar.appendText(text)
            } catch is CancellationError {
                self.voiceOverlay.hide()
            } catch let error as AsrServiceError {
                self.voiceOverlay.hide()
                self.presentAsrError(error)
            } catch {
                self.voiceOverlay.hide()
                self.showVoiceToast("语音识别失败，请稍后重试")
            }
        }
    }

    private func presentAsrError(_ error: AsrServiceError) {
        guard case .notConfigured = error else {
            showVoiceToast(error.errorDescription ?? "语音识别失败，请稍后重试")
            return
        }
        let alert = UIAlertController(
            title: "语音识别未配置",
            message: "请先在「模型 Provider」页填写 DeepSeek API Key。",
            preferredStyle: .alert
        )
        alert.addAction(UIAlertAction(title: "取消", style: .cancel))
        alert.addAction(UIAlertAction(title: "去设置", style: .default) { [weak self] _ in
            guard let self else { return }
            (self.navigationController?.parent as? MainTabBarController)?
                .navigateFromChat(to: .settings)
        })
        present(alert, animated: true)
    }

    private func presentMicPermissionAlert() {
        let alert = UIAlertController(
            title: "没有麦克风权限",
            message: "请在系统设置中允许 Paboot 使用麦克风。",
            preferredStyle: .alert
        )
        alert.addAction(UIAlertAction(title: "取消", style: .cancel))
        alert.addAction(UIAlertAction(title: "去设置", style: .default) { _ in
            if let url = URL(string: UIApplication.openSettingsURLString) {
                UIApplication.shared.open(url)
            }
        })
        present(alert, animated: true)
    }

    @objc func handleAppBackground() {
        if isRecordingVoice { endVoice(cancelled: true) }
    }

    @objc func handleAudioInterruption(_ notification: Notification) {
        guard
            let info = notification.userInfo,
            let raw = info[AVAudioSessionInterruptionTypeKey] as? UInt,
            let type = AVAudioSession.InterruptionType(rawValue: raw),
            type == .began
        else { return }
        if isRecordingVoice { endVoice(cancelled: true) }
    }

    func showVoiceToast(_ text: String) {
        voiceToastView?.removeFromSuperview()
        let container = UIView()
        container.backgroundColor = Theme.Colors.surface2
        container.layer.cornerRadius = 14
        container.layer.cornerCurve = .continuous
        container.translatesAutoresizingMaskIntoConstraints = false

        let label = UILabel()
        label.text = text
        label.font = Typography.caption
        label.textColor = Theme.Colors.textPrimary
        label.numberOfLines = 0
        label.textAlignment = .center
        label.translatesAutoresizingMaskIntoConstraints = false
        container.addSubview(label)
        view.addSubview(container)

        NSLayoutConstraint.activate([
            label.topAnchor.constraint(equalTo: container.topAnchor, constant: Spacing.xs),
            label.bottomAnchor.constraint(equalTo: container.bottomAnchor, constant: -Spacing.xs),
            label.leadingAnchor.constraint(equalTo: container.leadingAnchor, constant: Spacing.sm),
            label.trailingAnchor.constraint(equalTo: container.trailingAnchor, constant: -Spacing.sm),
            container.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            container.bottomAnchor.constraint(equalTo: bottomStack.topAnchor, constant: -Spacing.xs),
            container.leadingAnchor.constraint(greaterThanOrEqualTo: view.leadingAnchor, constant: Spacing.lg),
            container.trailingAnchor.constraint(lessThanOrEqualTo: view.trailingAnchor, constant: -Spacing.lg),
        ])
        voiceToastView = container
        UIView.animate(withDuration: 0.2, delay: 2.2, options: [.curveEaseInOut]) {
            container.alpha = 0
        } completion: { _ in
            container.removeFromSuperview()
        }
    }

}
