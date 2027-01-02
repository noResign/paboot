import PabootProtocol
import UIKit

/// 「添加待办」sheet: a 3-line title field plus priority chips, mirroring
/// Android's `AddTodoDialog`.
final class TodoComposerViewController: UIViewController {
    private let onCreate: (String, String) -> Void
    private let titleView = UITextView()
    private let placeholderLabel = UILabel()
    private let priorityStack = UIStackView()
    private var priorityChips: [(value: String, chip: TodoChipButton)] = []
    private var priority = "none"
    private var addItem: UIBarButtonItem?

    init(onCreate: @escaping (String, String) -> Void) {
        self.onCreate = onCreate
        super.init(nibName: nil, bundle: nil)
        title = "添加待办"
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.Colors.background

        navigationItem.leftBarButtonItem = UIBarButtonItem(
            title: "取消",
            style: .plain,
            target: self,
            action: #selector(cancelTapped)
        )
        let add = UIBarButtonItem(title: "添加", style: .done, target: self, action: #selector(addTapped))
        add.isEnabled = false
        navigationItem.rightBarButtonItem = add
        addItem = add

        titleView.font = Typography.body
        titleView.textColor = Theme.Colors.textPrimary
        titleView.backgroundColor = Theme.Colors.surface
        titleView.layer.cornerRadius = Radius.card
        titleView.layer.borderWidth = 1
        titleView.layer.borderColor = Theme.Colors.border.cgColor
        titleView.textContainerInset = UIEdgeInsets(top: 10, left: 8, bottom: 10, right: 8)
        titleView.delegate = self
        titleView.translatesAutoresizingMaskIntoConstraints = false
        titleView.heightAnchor.constraint(greaterThanOrEqualToConstant: 84).isActive = true

        placeholderLabel.text = "要做什么？"
        placeholderLabel.font = Typography.body
        placeholderLabel.textColor = Theme.Colors.textMuted
        placeholderLabel.translatesAutoresizingMaskIntoConstraints = false
        titleView.addSubview(placeholderLabel)
        NSLayoutConstraint.activate([
            placeholderLabel.topAnchor.constraint(equalTo: titleView.topAnchor, constant: 10),
            placeholderLabel.leadingAnchor.constraint(equalTo: titleView.leadingAnchor, constant: 13),
        ])

        let priorityCaption = UILabel()
        priorityCaption.text = "优先级"
        priorityCaption.font = Typography.caption
        priorityCaption.textColor = Theme.Colors.textSecondary

        priorityStack.axis = .horizontal
        priorityStack.spacing = Spacing.xs
        priorityStack.alignment = .center
        for value in todoPriorityValues {
            let chip = TodoChipButton(title: todoPriorityLabel(value))
            chip.isOn = value == priority
            chip.addAction(UIAction { [weak self] _ in self?.selectPriority(value) }, for: .touchUpInside)
            priorityStack.addArrangedSubview(chip)
            priorityChips.append((value, chip))
        }

        let stack = UIStackView(arrangedSubviews: [titleView, priorityCaption, priorityStack])
        stack.axis = .vertical
        stack.spacing = Spacing.sm
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: Spacing.lg),
            stack.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: Spacing.lg),
            stack.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -Spacing.lg),
        ])
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        titleView.becomeFirstResponder()
    }

    @objc private func cancelTapped() {
        dismiss(animated: true)
    }

    @objc private func addTapped() {
        let value = titleView.text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.isEmpty else { return }
        onCreate(value, priority)
        dismiss(animated: true)
    }

    private func selectPriority(_ value: String) {
        priority = value
        for entry in priorityChips {
            entry.chip.isOn = entry.value == value
        }
    }
}

extension TodoComposerViewController: UITextViewDelegate {
    func textViewDidChange(_ textView: UITextView) {
        placeholderLabel.isHidden = !textView.text.isEmpty
        addItem?.isEnabled = !textView.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
}

