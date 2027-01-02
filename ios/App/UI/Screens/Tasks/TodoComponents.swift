import PabootProtocol
import UIKit

let todoPriorityValues = ["none", "low", "medium", "high"]
let todoPriorityLabels = ["无", "低", "中", "高"]

func todoPriorityLabel(_ value: String) -> String {
    guard let index = todoPriorityValues.firstIndex(of: value) else { return "无" }
    return todoPriorityLabels[index]
}

func todoDueLabel(_ ms: Int64) -> String {
    Formatters.monthDayTime(fromMilliseconds: ms)
}

func todoIsOverdue(_ todo: TodoDto) -> Bool {
    guard let due = todo.dueAt else { return false }
    return todo.status == "open" && due < Int64(Date().timeIntervalSince1970 * 1000)
}

// MARK: - Chips

/// FilterChip-style pill shared by the status filter, the priority pickers and
/// the composer — the UIKit counterpart of Android's `FilterChip`.
final class TodoChipButton: UIButton {
    var isOn = false {
        didSet { applySelection() }
    }

    init(title: String) {
        super.init(frame: .zero)
        var configuration = UIButton.Configuration.plain()
        configuration.title = title
        configuration.titleLineBreakMode = .byTruncatingTail
        configuration.contentInsets = NSDirectionalEdgeInsets(top: 5, leading: 13, bottom: 5, trailing: 13)
        configuration.background.cornerRadius = 15
        configuration.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { incoming in
            var result = incoming
            result.font = Typography.body
            return result
        }
        self.configuration = configuration
        translatesAutoresizingMaskIntoConstraints = false
        heightAnchor.constraint(greaterThanOrEqualToConstant: 30).isActive = true
        // Chips keep their title on one line: without these priorities the
        // surrounding header stack squeezes them and the title wraps
        // character by character (Android's FilterChip always sizes to its
        // label).
        setContentHuggingPriority(.required, for: .horizontal)
        setContentCompressionResistancePriority(.required, for: .horizontal)
        titleLabel?.numberOfLines = 1
        applySelection()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    private func applySelection() {
        guard var configuration = configuration else { return }
        configuration.baseForegroundColor = isOn ? Theme.Colors.primary : Theme.Colors.textSecondary
        configuration.background.backgroundColor = isOn ? Theme.Colors.primarySubtle : Theme.Colors.surface
        configuration.background.strokeColor = isOn ? .clear : Theme.Colors.border
        configuration.background.strokeWidth = isOn ? 0 : 1
        self.configuration = configuration
    }
}

