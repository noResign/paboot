import UIKit

/// The 任务 tab: a segmented switch between the global todo list and the
/// current workspace's scheduled tasks. Both are first-class children so their
/// state survives tab switches.
final class TasksHubViewController: UIViewController {
    private let segmented = UISegmentedControl(items: ["待办", "定时任务"])
    private let container = UIView()
    private let todosController: TodosViewController
    private let tasksController: TasksViewController
    private var current: UIViewController?

    init(
        tasksViewModel: ScheduledTasksViewModel? = nil,
        todosViewModel: TodosViewModel? = nil
    ) {
        self.todosController = TodosViewController(viewModel: todosViewModel)
        self.tasksController = TasksViewController(viewModel: tasksViewModel ?? ScheduledTasksViewModel())
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "任务"
        view.backgroundColor = Theme.Colors.background
        segmented.selectedSegmentIndex = 0
        segmented.addTarget(self, action: #selector(switchSection), for: .valueChanged)
        segmented.translatesAutoresizingMaskIntoConstraints = false
        container.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(segmented)
        view.addSubview(container)
        NSLayoutConstraint.activate([
            segmented.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 8),
            segmented.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 16),
            segmented.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16),
            container.topAnchor.constraint(equalTo: segmented.bottomAnchor, constant: 8),
            container.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            container.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            container.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
        show(todosController)
    }

    @objc private func switchSection() {
        show(segmented.selectedSegmentIndex == 1 ? tasksController : todosController)
    }

    private func show(_ controller: UIViewController) {
        guard controller !== current else { return }
        if let current {
            current.willMove(toParent: nil)
            current.view.removeFromSuperview()
            current.removeFromParent()
        }
        addChild(controller)
        controller.view.frame = container.bounds
        controller.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        container.addSubview(controller.view)
        controller.didMove(toParent: self)
        current = controller
    }
}
