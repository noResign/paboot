import Combine
import PabootProtocol
import UIKit

final class TodoDetailViewController: UIViewController {
    private var todo: TodoDto
    private let viewModel: TodosViewModel
    private let scrollView = UIScrollView()
    private let contentStack = UIStackView()
    private let titleField = UITextField()
    private let priorityStack = UIStackView()
    private var priorityChips: [(value: String, chip: TodoChipButton)] = []
    private let metaLabel = UILabel()
    private let tagsField = UITextField()
    private let tagsSavedLabel = UILabel()
    private var tagsSavedGeneration = 0
    private let subtasksStack = UIStackView()
    private let newSubtaskField = UITextField()

    init(todo: TodoDto, viewModel: TodosViewModel) {
        self.todo = todo
        self.viewModel = viewModel
        super.init(nibName: nil, bundle: nil)
        title = "待办"
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.Colors.background

        // Tapping anywhere that is not a control puts the keyboard away.
        let dismissTap = UITapGestureRecognizer(target: self, action: #selector(dismissKeyboard))
        dismissTap.cancelsTouchesInView = false
        dismissTap.delegate = self
        view.addGestureRecognizer(dismissTap)

        titleField.text = todo.title
        titleField.font = Typography.cardTitle
        titleField.textColor = Theme.Colors.textPrimary
        titleField.borderStyle = .none
        titleField.returnKeyType = .done
        titleField.clearButtonMode = .whileEditing
        titleField.delegate = self
        titleField.accessibilityLabel = "标题"

        priorityStack.axis = .horizontal
        priorityStack.spacing = Spacing.xs
        priorityStack.alignment = .center
        for value in todoPriorityValues {
            let chip = TodoChipButton(title: todoPriorityLabel(value))
            chip.isOn = value == todo.priority
            chip.addAction(UIAction { [weak self] _ in self?.changePriority(value) }, for: .touchUpInside)
            priorityStack.addArrangedSubview(chip)
            priorityChips.append((value, chip))
        }

        metaLabel.font = Typography.caption
        metaLabel.textColor = Theme.Colors.textSecondary
        metaLabel.numberOfLines = 0

        tagsField.text = todo.tags.joined(separator: ", ")
        tagsField.font = Typography.body
        tagsField.placeholder = "标签（逗号分隔）"
        tagsField.borderStyle = .roundedRect
        tagsField.clearButtonMode = .whileEditing
        tagsField.autocapitalizationType = .none
        tagsField.autocorrectionType = .no
        // Editing again invalidates the "已保存" receipt.
        tagsField.addAction(UIAction { [weak self] _ in
            guard let self else { return }
            self.tagsSavedGeneration += 1
            self.tagsSavedLabel.alpha = 0
        }, for: .editingChanged)
        var saveTagsConfiguration = UIButton.Configuration.plain()
        saveTagsConfiguration.title = "保存标签"
        saveTagsConfiguration.baseForegroundColor = Theme.Colors.primary
        let saveTags = UIButton(configuration: saveTagsConfiguration)
        saveTags.setContentHuggingPriority(.required, for: .horizontal)
        saveTags.setContentCompressionResistancePriority(.required, for: .horizontal)
        saveTags.addAction(UIAction { [weak self] _ in self?.saveTagsTapped() }, for: .touchUpInside)

        // A quiet receipt next to the button: the tag save is a PATCH with no
        // visible field change, so without this it looks like nothing happened.
        tagsSavedLabel.text = "已保存"
        tagsSavedLabel.font = Typography.caption
        tagsSavedLabel.textColor = Theme.Colors.success
        tagsSavedLabel.alpha = 0
        tagsSavedLabel.isAccessibilityElement = false
        tagsSavedLabel.setContentHuggingPriority(.required, for: .horizontal)
        tagsSavedLabel.setContentCompressionResistancePriority(.required, for: .horizontal)

        let tagRow = UIStackView(arrangedSubviews: [tagsField, tagsSavedLabel, saveTags])
        tagRow.axis = .horizontal
        tagRow.alignment = .center
        tagRow.spacing = Spacing.xs

        let subtaskCaption = UILabel()
        subtaskCaption.text = "子任务"
        subtaskCaption.font = Typography.cardTitle
        subtaskCaption.textColor = Theme.Colors.textPrimary

        subtasksStack.axis = .vertical
        subtasksStack.spacing = Spacing.xxs

        newSubtaskField.font = Typography.body
        newSubtaskField.borderStyle = .roundedRect
        newSubtaskField.placeholder = "添加子任务…"
        newSubtaskField.returnKeyType = .done
        newSubtaskField.delegate = self
        var addConfiguration = UIButton.Configuration.plain()
        addConfiguration.image = UIImage(
            systemName: "plus",
            withConfiguration: UIImage.SymbolConfiguration(pointSize: 15, weight: .semibold)
        )
        addConfiguration.baseForegroundColor = Theme.Colors.primary
        let addSubtask = UIButton(configuration: addConfiguration)
        addSubtask.accessibilityLabel = "添加子任务"
        addSubtask.addAction(UIAction { [weak self] _ in self?.addSubtaskTapped() }, for: .touchUpInside)
        let subtaskRow = UIStackView(arrangedSubviews: [newSubtaskField, addSubtask])
        subtaskRow.axis = .horizontal
        subtaskRow.alignment = .center
        subtaskRow.spacing = Spacing.xs

        contentStack.axis = .vertical
        contentStack.spacing = Spacing.sm
        // No complete/delete actions here: the status checkbox lives on the
        // list row and deletion is the row's swipe action.
        let sections: [UIView] = [
            titleField,
            priorityStack,
            metaLabel,
            tagRow,
            divider(),
            subtaskCaption,
            subtasksStack,
            subtaskRow,
        ]
        for view in sections {
            contentStack.addArrangedSubview(view)
        }
        contentStack.translatesAutoresizingMaskIntoConstraints = false

        scrollView.alwaysBounceVertical = true
        scrollView.keyboardDismissMode = .interactive
        scrollView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(scrollView)
        scrollView.addSubview(contentStack)
        NSLayoutConstraint.activate([
            scrollView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            scrollView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            scrollView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            scrollView.bottomAnchor.constraint(equalTo: view.bottomAnchor),

            contentStack.topAnchor.constraint(equalTo: scrollView.contentLayoutGuide.topAnchor, constant: Spacing.lg),
            contentStack.bottomAnchor.constraint(
                equalTo: scrollView.contentLayoutGuide.bottomAnchor,
                constant: -Spacing.xl
            ),
            contentStack.leadingAnchor.constraint(
                equalTo: scrollView.contentLayoutGuide.leadingAnchor,
                constant: Spacing.lg
            ),
            contentStack.trailingAnchor.constraint(
                equalTo: scrollView.contentLayoutGuide.trailingAnchor,
                constant: -Spacing.lg
            ),
            contentStack.widthAnchor.constraint(
                equalTo: scrollView.frameLayoutGuide.widthAnchor,
                constant: -Spacing.lg * 2
            ),
        ])

        render()
    }

    private func divider() -> UIView {
        let line = UIView()
        line.backgroundColor = Theme.Colors.border
        line.heightAnchor.constraint(equalToConstant: 1).isActive = true
        return line
    }

    // MARK: State

    private func render() {
        titleField.text = todo.title
        for entry in priorityChips {
            entry.chip.isOn = entry.value == todo.priority
        }
        metaLabel.attributedText = metaLine()
        rebuildSubtasks()
    }

    private func metaLine() -> NSAttributedString {
        let source = "\(todo.source == "ai" ? "AI 创建" : "手动创建") · \(viewModel.workspaceName(todo.workspaceId))"
        let result = NSMutableAttributedString(
            string: source,
            attributes: [.font: Typography.caption, .foregroundColor: Theme.Colors.textSecondary]
        )
        if let due = todo.dueAt {
            let color = todoIsOverdue(todo) ? Theme.Colors.error : Theme.Colors.textSecondary
            result.append(NSAttributedString(
                string: "  ·  截止 \(todoDueLabel(due))",
                attributes: [.font: Typography.caption, .foregroundColor: color]
            ))
        }
        return result
    }

    private func rebuildSubtasks() {
        subtasksStack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        for subtask in todo.subtasks {
            let check = UIButton(type: .system)
            var checkConfiguration = UIButton.Configuration.plain()
            checkConfiguration.contentInsets = .zero
            checkConfiguration.image = UIImage(
                systemName: subtask.done ? "checkmark.circle.fill" : "circle",
                withConfiguration: UIImage.SymbolConfiguration(pointSize: 18, weight: .regular)
            )
            checkConfiguration.baseForegroundColor = subtask.done ? Theme.Colors.primary : Theme.Colors.textMuted
            check.configuration = checkConfiguration
            check.accessibilityLabel = subtask.done ? "标为未完成" : "标为完成"
            check.widthAnchor.constraint(equalToConstant: 28).isActive = true
            check.heightAnchor.constraint(equalToConstant: 28).isActive = true
            check.addAction(UIAction { [weak self] _ in self?.toggleSubtask(subtask) }, for: .touchUpInside)

            let label = UILabel()
            label.font = Typography.body
            label.numberOfLines = 0
            if subtask.done {
                label.attributedText = NSAttributedString(
                    string: subtask.title,
                    attributes: [
                        .font: Typography.body,
                        .foregroundColor: Theme.Colors.textSecondary,
                        .strikethroughStyle: NSUnderlineStyle.single.rawValue,
                    ]
                )
            } else {
                label.text = subtask.title
                label.textColor = Theme.Colors.textPrimary
            }

            let remove = UIButton(type: .system)
            var removeConfiguration = UIButton.Configuration.plain()
            removeConfiguration.contentInsets = .zero
            removeConfiguration.image = UIImage(
                systemName: "xmark",
                withConfiguration: UIImage.SymbolConfiguration(pointSize: 13, weight: .regular)
            )
            removeConfiguration.baseForegroundColor = Theme.Colors.textMuted
            remove.configuration = removeConfiguration
            remove.accessibilityLabel = "删除子任务"
            remove.widthAnchor.constraint(equalToConstant: 28).isActive = true
            remove.heightAnchor.constraint(equalToConstant: 28).isActive = true
            remove.addAction(UIAction { [weak self] _ in self?.removeSubtask(subtask) }, for: .touchUpInside)

            let row = UIStackView(arrangedSubviews: [check, label, remove])
            row.axis = .horizontal
            row.alignment = .center
            row.spacing = Spacing.xxs
            subtasksStack.addArrangedSubview(row)
        }
    }

    /// Mutations upsert into the shared view model, so the sheet can re-render
    /// from that snapshot instead of refetching the whole list.
    private func syncFromViewModel() {
        if let fresh = viewModel.state.todos.first(where: { $0.id == todo.id }) {
            todo = fresh
            render()
        } else {
            dismiss(animated: true)
        }
    }

    // MARK: Actions

    private func changePriority(_ value: String) {
        Task {
            await viewModel.update(id: todo.id, body: UpdateTodoRequest(priority: value))
            syncFromViewModel()
        }
    }

    private func saveTagsTapped() {
        let tags = (tagsField.text ?? "")
            .split(separator: ",")
            .map { $0.trimmingCharacters(in: .whitespaces) }
            .filter { !$0.isEmpty }
        Task {
            let saved = await viewModel.update(id: todo.id, body: UpdateTodoRequest(tags: tags))
            syncFromViewModel()
            guard saved else { return }
            tagsField.resignFirstResponder()
            showTagsSaved()
        }
    }

    /// Flashes the "已保存" receipt next to the save button, then fades it out.
    private func showTagsSaved() {
        tagsSavedGeneration += 1
        let generation = tagsSavedGeneration
        tagsSavedLabel.alpha = 1
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: 1_600_000_000)
            guard let self, self.tagsSavedGeneration == generation else { return }
            UIView.animate(withDuration: 0.3) {
                self.tagsSavedLabel.alpha = 0
            }
        }
    }

    @objc private func dismissKeyboard() {
        view.endEditing(true)
    }

    private func addSubtaskTapped() {
        let title = (newSubtaskField.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty else { return }
        newSubtaskField.text = ""
        Task {
            await viewModel.addSubtask(id: todo.id, title: title)
            syncFromViewModel()
        }
    }

    private func toggleSubtask(_ subtask: TodoSubtaskDto) {
        Task {
            await viewModel.toggleSubtask(id: todo.id, subtaskId: subtask.id, done: !subtask.done)
            syncFromViewModel()
        }
    }

    private func removeSubtask(_ subtask: TodoSubtaskDto) {
        Task {
            await viewModel.deleteSubtask(id: todo.id, subtaskId: subtask.id)
            syncFromViewModel()
        }
    }
}

extension TodoDetailViewController: UIGestureRecognizerDelegate {
    /// Only blank areas dismiss the keyboard; controls keep their own taps
    /// (tapping the tags field a second time must not blur it).
    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        var candidate = touch.view
        while let view = candidate {
            if view is UIControl { return false }
            candidate = view.superview
        }
        return true
    }
}

extension TodoDetailViewController: UITextFieldDelegate {
    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        if textField === newSubtaskField {
            addSubtaskTapped()
        }
        textField.resignFirstResponder()
        return true
    }

    func textFieldDidEndEditing(_ textField: UITextField) {
        guard textField === titleField else { return }
        let value = (textField.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty, value != todo.title else {
            textField.text = todo.title
            return
        }
        Task {
            await viewModel.update(id: todo.id, body: UpdateTodoRequest(title: value))
            syncFromViewModel()
        }
    }
}

