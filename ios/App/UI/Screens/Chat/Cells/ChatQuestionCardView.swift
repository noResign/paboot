import Foundation
import PabootMarkdownUI
import PabootProtocol
import UIKit


final class ChatQuestionCardView: ChatBlockView {
    var onSubmit: ((String, String, [String: [String]]) -> Void)?

    private let stack = UIStackView()
    private var toolUseId = ""
    private var questions: [QuestionDto] = []
    private var selections: [Int: Set<String>] = [:]
    /// Per-question "其他" free-text answer (used when no option fits).
    private var otherActive: [Int: Bool] = [:]
    private var otherTexts: [Int: String] = [:]
    private var submitButton: UIButton?
    private var answered = false
    private var answerStatus: String?
    /// Replayed choice, used to repopulate `selections` on the first update.
    private var answers: [String: [String]]?
    private var answerText: String?
    private var streaming = false
    private var permissionId: String?

    /// Settled by the daemon, or a blocking ask whose run already ended: the
    /// permission id is dead, so this is a record rather than an actionable ask.
    private var resolved: Bool { answered || answerStatus != nil }
    private var closed: Bool { !resolved && permissionId != nil && !streaming }
    private var readOnly: Bool { resolved || closed }

    override init(frame: CGRect) {
        super.init(frame: frame)

        backgroundColor = Theme.Colors.surface2
        layer.cornerRadius = Radius.card

        stack.axis = .vertical
        stack.spacing = Spacing.sm
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)

        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: topAnchor, constant: Spacing.sm),
            stack.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -Spacing.sm),
            stack.leadingAnchor.constraint(equalTo: leadingAnchor, constant: Spacing.sm),
            stack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -Spacing.sm),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func update(block: ContentBlock, streaming: Bool) {
        guard case .question(let block) = block else { return }

        // Reconfigures fire on every stream tick; only rebuild the option rows
        // when the card's content or interaction state actually changed.
        guard block.toolUseId != toolUseId
            || block.questions != questions
            || block.answered != answered
            || block.answerStatus != answerStatus
            || block.answers != answers
            || block.answerText != answerText
            || block.permissionId != permissionId
            || streaming != self.streaming else {
            return
        }

        self.streaming = streaming
        permissionId = block.permissionId
        answerStatus = block.answerStatus
        answers = block.answers
        answerText = block.answerText

        if block.toolUseId != toolUseId {
            toolUseId = block.toolUseId
            questions = block.questions
            selections.removeAll()
            otherActive.removeAll()
            otherTexts.removeAll()
            // A question replayed from history carries the user's choice; without
            // restoring it the card could only say "answered" and the user would
            // have to re-read the transcript to find out what they picked.
            restoreSelections(from: block.answers, answerText: block.answerText)
        } else if block.questions != questions {
            questions = block.questions
        }
        answered = block.answered

        render()
        notifyEnclosingTableHeightChanged(animated: false)
    }

    private var allAnswered: Bool {
        !questions.isEmpty && questions.indices.allSatisfy { index in
            if !(selections[index] ?? []).isEmpty { return true }
            guard otherActive[index] == true else { return false }
            let text = otherTexts[index]?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            return !text.isEmpty
        }
    }

    private func render() {
        stack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        submitButton = nil

        for (index, question) in questions.enumerated() {
            if let header = question.header, !header.isEmpty {
                let headerLabel = UILabel()
                headerLabel.text = header
                headerLabel.font = Typography.caption
                headerLabel.textColor = Theme.Colors.primary
                stack.addArrangedSubview(headerLabel)
            }

            let questionLabel = UILabel()
            questionLabel.text = question.question
            questionLabel.font = Typography.cardTitle
            questionLabel.textColor = Theme.Colors.textPrimary
            questionLabel.numberOfLines = 0
            stack.addArrangedSubview(questionLabel)

            for option in question.options {
                let row = QuestionOptionRow(
                    label: option.label,
                    detail: option.description,
                    selected: selections[index]?.contains(option.label) == true
                )
                row.isEnabled = !readOnly
                row.onTap = { [weak self] in
                    self?.toggle(
                        index: index,
                        label: option.label,
                        multiSelect: question.multiSelect == true
                    )
                }
                stack.addArrangedSubview(row)
            }

            let other = QuestionOptionRow(
                label: "其他",
                detail: "自己输入答案",
                selected: otherActive[index] == true
            )
            other.isEnabled = !readOnly
            other.onTap = { [weak self] in self?.toggleOther(index) }
            stack.addArrangedSubview(other)

            if otherActive[index] == true {
                let field = UITextField()
                field.text = otherTexts[index] ?? ""
                field.placeholder = "输入你的答案"
                field.font = Typography.body
                field.textColor = Theme.Colors.textPrimary
                field.borderStyle = .roundedRect
                field.isEnabled = !readOnly
                field.tag = index
                field.addTarget(self, action: #selector(otherTextChanged(_:)), for: .editingChanged)
                stack.addArrangedSubview(field)
                field.heightAnchor.constraint(greaterThanOrEqualToConstant: 36).isActive = true
            }
        }

        if answered || answerStatus == "allowed" {
            // The picks are marked above; naming them here is what makes a
            // replayed card readable at a glance.
            stack.addArrangedSubview(statusLabel(answeredSummary() ?? "已发送答案"))
        } else if answerStatus == "denied" {
            stack.addArrangedSubview(statusLabel("已回答拒绝；Bot 会自行处理。"))
        } else if answerStatus == "timed_out" {
            stack.addArrangedSubview(statusLabel("超时未回答；Bot 会自行处理。"))
        } else if closed {
            stack.addArrangedSubview(statusLabel("这次提问已结束（运行结束或超时），无法再回答。"))
        } else if streaming && permissionId == nil {
            stack.addArrangedSubview(statusLabel("等待本轮结束…"))
        } else {
            var configuration = UIButton.Configuration.tinted()
            configuration.title = "发送答案"
            configuration.baseForegroundColor = Theme.Colors.primary
            configuration.baseBackgroundColor = Theme.Colors.primary
            configuration.cornerStyle = .medium

            let button = UIButton(configuration: configuration)
            button.isEnabled = allAnswered
            button.addAction(
                UIAction { [weak self] _ in self?.submit() },
                for: .touchUpInside
            )
            stack.addArrangedSubview(button)
            submitButton = button

            if !allAnswered {
                stack.addArrangedSubview(statusLabel("还有问题未选择"))
            }
        }
    }

    /// The marker `submit` uses for a typed answer.
    private static let otherPrefix = "其他："

    /// Rebuild the card's picks from a replayed answer.
    ///
    /// Labels that are not options were typed into「其他」, so they come back as
    /// text rather than as a selection that renders as nothing.
    private func restoreSelections(from answers: [String: [String]]?, answerText: String?) {
        if let answers {
            for (index, question) in questions.enumerated() {
                guard let labels = answers[question.id ?? String(index)] else { continue }
                let known = Set(question.options.map(\.label))
                var picked: Set<String> = []
                var typed: [String] = []
                for label in labels {
                    if known.contains(label) {
                        picked.insert(label)
                    } else if label.hasPrefix(Self.otherPrefix) {
                        typed.append(String(label.dropFirst(Self.otherPrefix.count)))
                    } else {
                        typed.append(label)
                    }
                }
                if !picked.isEmpty { selections[index] = picked }
                if !typed.isEmpty {
                    otherActive[index] = true
                    otherTexts[index] = typed.joined(separator: "、")
                }
            }
        }
        // A free-text answer belongs to no single question, so it goes in the
        // first one — where the user typed it.
        if let answerText, !answerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
           !questions.isEmpty {
            otherActive[0] = true
            otherTexts[0] = answerText.trimmingCharacters(in: .whitespacesAndNewlines)
        }
    }

    /// 「你的选择：A、B」; nil when nothing was recorded (older daemon).
    private func answeredSummary() -> String? {
        let parts: [String] = questions.indices.compactMap { index in
            var picked = Array(selections[index] ?? []).sorted()
            if otherActive[index] == true {
                let typed = (otherTexts[index] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                if !typed.isEmpty { picked.append(typed) }
            }
            return picked.isEmpty ? nil : picked.joined(separator: "、")
        }
        guard !parts.isEmpty else { return nil }
        return "你的选择：" + parts.joined(separator: "；")
    }

    private func statusLabel(_ text: String) -> UILabel {
        let label = UILabel()
        label.text = text
        label.font = Typography.caption
        label.textColor = Theme.Colors.textSecondary
        return label
    }

    private func toggle(index: Int, label: String, multiSelect: Bool) {
        guard !readOnly else { return }

        var current = selections[index] ?? []
        if multiSelect {
            if current.contains(label) {
                current.remove(label)
            } else {
                current.insert(label)
            }
        } else {
            current = [label]
            otherActive.removeValue(forKey: index)
            otherTexts.removeValue(forKey: index)
        }
        selections[index] = current
        render()
    }

    private func toggleOther(_ index: Int) {
        guard !readOnly, index < questions.count else { return }
        if questions[index].multiSelect == true {
            otherActive[index] = !(otherActive[index] == true)
        } else {
            selections[index] = []
            otherActive[index] = true
        }
        render()
        notifyEnclosingTableHeightChanged(animated: false)
    }

    @objc private func otherTextChanged(_ sender: UITextField) {
        otherTexts[sender.tag] = sender.text ?? ""
        submitButton?.isEnabled = allAnswered
    }

    private func submit() {
        guard allAnswered, !readOnly else { return }

        var structured: [String: [String]] = [:]
        let answer = questions.enumerated().map { index, question in
            var parts = question.options
                .map(\.label)
                .filter { selections[index]?.contains($0) == true }
            if otherActive[index] == true {
                let custom = otherTexts[index]?.trimmingCharacters(in: .whitespacesAndNewlines)
                    ?? ""
                if !custom.isEmpty {
                    parts.append("其他：\(custom)")
                }
            }
            structured[question.id ?? String(index)] = parts
            return "关于「\(question.question)」，我的选择是：\(parts.joined(separator: "、"))"
        }
        .joined(separator: "\n")

        onSubmit?(toolUseId, answer, structured)
    }
}

private final class QuestionOptionRow: UIControl {
    var onTap: (() -> Void)?

    private let iconView = UIImageView()
    private let titleLabel = UILabel()
    private let detailLabel = UILabel()

    init(label: String, detail: String?, selected: Bool) {
        super.init(frame: .zero)

        backgroundColor = selected ? Theme.Colors.primarySubtle : .clear
        layer.cornerRadius = 8

        iconView.image = UIImage(systemName: selected ? "checkmark.circle.fill" : "circle")
        iconView.tintColor = selected ? Theme.Colors.primary : Theme.Colors.textMuted
        iconView.contentMode = .scaleAspectFit
        iconView.translatesAutoresizingMaskIntoConstraints = false

        titleLabel.text = label
        titleLabel.font = Typography.body
        titleLabel.textColor = Theme.Colors.textPrimary
        titleLabel.numberOfLines = 0

        var labels: [UILabel] = [titleLabel]
        if let detail, !detail.isEmpty {
            detailLabel.text = detail
            detailLabel.font = Typography.caption
            detailLabel.textColor = Theme.Colors.textSecondary
            detailLabel.numberOfLines = 0
            labels.append(detailLabel)
        }

        let textStack = UIStackView(arrangedSubviews: labels)
        textStack.axis = .vertical
        textStack.spacing = 2
        textStack.isUserInteractionEnabled = false
        textStack.translatesAutoresizingMaskIntoConstraints = false

        addSubview(iconView)
        addSubview(textStack)

        NSLayoutConstraint.activate([
            iconView.leadingAnchor.constraint(equalTo: leadingAnchor, constant: Spacing.xs),
            iconView.topAnchor.constraint(equalTo: topAnchor, constant: Spacing.xs),
            iconView.widthAnchor.constraint(equalToConstant: 18),
            iconView.heightAnchor.constraint(equalToConstant: 18),

            textStack.leadingAnchor.constraint(equalTo: iconView.trailingAnchor, constant: Spacing.xs),
            textStack.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -Spacing.xs),
            textStack.topAnchor.constraint(equalTo: topAnchor, constant: Spacing.xs),
            textStack.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -Spacing.xs),
            heightAnchor.constraint(greaterThanOrEqualToConstant: 36),
        ])

        addAction(UIAction { [weak self] _ in self?.onTap?() }, for: .touchUpInside)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override var isHighlighted: Bool {
        didSet {
            alpha = isHighlighted ? 0.6 : 1
        }
    }
}
