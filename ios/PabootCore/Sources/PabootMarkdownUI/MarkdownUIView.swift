#if canImport(UIKit)
import UIKit

/// Reusable Markdown view backed by `MarkdownBlockCompiler`.
///
/// Consecutive prose blocks (headings, paragraphs, lists, blockquotes) collapse into
/// a single `UILabel`, while code blocks and tables use pre-measured views that avoid
/// `layoutSubviews` double-layout jumps.
public final class MarkdownUIView: UIView {
    private let stack = UIStackView()
    private let style: MarkdownUIStyle
    private var renderedSource = ""

    public init(style: MarkdownUIStyle) {
        self.style = style
        super.init(frame: .zero)
        translatesAutoresizingMaskIntoConstraints = false

        stack.axis = .vertical
        stack.spacing = 8
        stack.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stack)

        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: topAnchor),
            stack.bottomAnchor.constraint(equalTo: bottomAnchor),
            stack.leadingAnchor.constraint(equalTo: leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: trailingAnchor),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    public func update(markdown: String) {
        guard markdown != renderedSource else { return }
        renderedSource = markdown
        let compiled = MarkdownBlockCompiler.compile(markdown, style: style)
        stack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        for block in compiled {
            switch block {
            case .richText(let attributed):
                let label = UILabel()
                label.numberOfLines = 0
                label.attributedText = attributed
                label.translatesAutoresizingMaskIntoConstraints = false
                stack.addArrangedSubview(label)
            case .code(_, _, let highlighted):
                let view = MarkdownCodeBlockView(style: style)
                view.configure(highlighted: highlighted)
                stack.addArrangedSubview(view)
            case .table(let headers, let rows, let columnWidths, let height):
                let view = MarkdownTableView(style: style)
                view.configure(headers: headers, rows: rows, columnWidths: columnWidths, height: height)
                stack.addArrangedSubview(view)
            case .rule:
                let line = UIView()
                line.backgroundColor = style.borderColor
                line.translatesAutoresizingMaskIntoConstraints = false
                line.heightAnchor.constraint(equalToConstant: 1).isActive = true
                stack.addArrangedSubview(line)
            }
        }
    }
}

/// Bounded scrollable code block view whose height is resolved synchronously on first
/// measurement (`systemLayoutSizeFitting`) instead of mutating constraints in `layoutSubviews`.
public final class MarkdownCodeBlockView: UIView {
    public static let maxHeight: CGFloat = 200
    public static let minHeight: CGFloat = 28

    private let scrollView = UIScrollView()
    private let label = UILabel()
    private var heightConstraint: NSLayoutConstraint!
    private var currentAttributed: NSAttributedString?
    private var measuredWidth: CGFloat = 0

    public init(style: MarkdownUIStyle) {
        super.init(frame: .zero)
        translatesAutoresizingMaskIntoConstraints = false

        backgroundColor = style.codeBackgroundColor
        layer.cornerRadius = 6

        scrollView.translatesAutoresizingMaskIntoConstraints = false
        scrollView.showsVerticalScrollIndicator = true
        scrollView.alwaysBounceVertical = false
        addSubview(scrollView)

        label.numberOfLines = 0
        label.translatesAutoresizingMaskIntoConstraints = false
        scrollView.addSubview(label)

        NSLayoutConstraint.activate([
            scrollView.topAnchor.constraint(equalTo: topAnchor, constant: 8),
            scrollView.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -8),
            scrollView.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 8),
            scrollView.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -8),

            label.topAnchor.constraint(equalTo: scrollView.contentLayoutGuide.topAnchor),
            label.bottomAnchor.constraint(equalTo: scrollView.contentLayoutGuide.bottomAnchor),
            label.leadingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.leadingAnchor),
            label.trailingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.trailingAnchor),
            label.widthAnchor.constraint(equalTo: scrollView.frameLayoutGuide.widthAnchor),
        ])

        heightConstraint = heightAnchor.constraint(equalToConstant: Self.minHeight)
        heightConstraint.priority = .defaultHigh
        heightConstraint.isActive = true
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    public func configure(highlighted: NSAttributedString, availableWidth: CGFloat? = nil) {
        currentAttributed = highlighted
        label.attributedText = highlighted
        scrollView.setContentOffset(.zero, animated: false)
        measuredWidth = 0
        if let availableWidth, availableWidth > 16 {
            updateHeight(forContainerWidth: availableWidth)
        }
    }

    public static func measureHeight(for highlighted: NSAttributedString, containerWidth: CGFloat) -> CGFloat {
        let textWidth = max(containerWidth - 16, 1)
        let rect = highlighted.boundingRect(
            with: CGSize(width: textWidth, height: .greatestFiniteMagnitude),
            options: [.usesLineFragmentOrigin, .usesFontLeading],
            context: nil
        )
        return ceil(min(max(rect.height + 16, minHeight), maxHeight))
    }

    public override func systemLayoutSizeFitting(
        _ targetSize: CGSize,
        withHorizontalFittingPriority horizontalFittingPriority: UILayoutPriority,
        verticalFittingPriority: UILayoutPriority
    ) -> CGSize {
        if targetSize.width > 16 {
            updateHeight(forContainerWidth: targetSize.width)
        }
        return super.systemLayoutSizeFitting(
            targetSize,
            withHorizontalFittingPriority: horizontalFittingPriority,
            verticalFittingPriority: verticalFittingPriority
        )
    }

    public override func layoutSubviews() {
        super.layoutSubviews()
        if bounds.width > 16, abs(bounds.width - measuredWidth) > 0.5 {
            updateHeight(forContainerWidth: bounds.width)
        }
    }

    private func updateHeight(forContainerWidth width: CGFloat) {
        guard let attributed = currentAttributed else { return }
        measuredWidth = width
        let target = Self.measureHeight(for: attributed, containerWidth: width)
        if abs(heightConstraint.constant - target) > 0.5 {
            heightConstraint.constant = target
        }
    }
}

/// Horizontally scrollable Markdown table view whose exact height is pre-computed from
/// fixed column widths so UIKit never performs a second layout pass.
public final class MarkdownTableView: UIView {
    private let scrollView = UIScrollView()
    private let rowsStack = UIStackView()
    private let style: MarkdownUIStyle
    private var heightConstraint: NSLayoutConstraint!

    public init(style: MarkdownUIStyle) {
        self.style = style
        super.init(frame: .zero)
        translatesAutoresizingMaskIntoConstraints = false

        backgroundColor = style.surfaceColor
        layer.cornerRadius = 8

        scrollView.translatesAutoresizingMaskIntoConstraints = false
        scrollView.showsHorizontalScrollIndicator = true
        scrollView.alwaysBounceHorizontal = false
        addSubview(scrollView)

        rowsStack.axis = .vertical
        rowsStack.spacing = 0
        rowsStack.translatesAutoresizingMaskIntoConstraints = false
        scrollView.addSubview(rowsStack)

        NSLayoutConstraint.activate([
            scrollView.topAnchor.constraint(equalTo: topAnchor, constant: 8),
            scrollView.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -8),
            scrollView.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 8),
            scrollView.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -8),

            rowsStack.topAnchor.constraint(equalTo: scrollView.contentLayoutGuide.topAnchor),
            rowsStack.bottomAnchor.constraint(equalTo: scrollView.contentLayoutGuide.bottomAnchor),
            rowsStack.leadingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.leadingAnchor),
            rowsStack.trailingAnchor.constraint(equalTo: scrollView.contentLayoutGuide.trailingAnchor),
        ])

        heightConstraint = heightAnchor.constraint(equalToConstant: 40)
        heightConstraint.priority = .defaultHigh
        heightConstraint.isActive = true
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    public func configure(
        headers: [String],
        rows: [[String]],
        columnWidths: [CGFloat],
        height: CGFloat
    ) {
        heightConstraint.constant = max(height, 36)
        scrollView.setContentOffset(.zero, animated: false)
        rowsStack.arrangedSubviews.forEach { $0.removeFromSuperview() }

        let columns = columnWidths.count
        guard columns > 0 else { return }

        let headerFont = Self.bold(style.bodyFont)
        addRow(
            headers,
            widths: columnWidths,
            columns: columns,
            font: headerFont,
            background: style.accentColor.withAlphaComponent(0.12)
        )
        addSeparator()

        for (index, row) in rows.enumerated() {
            addRow(
                row,
                widths: columnWidths,
                columns: columns,
                font: style.bodyFont,
                background: nil
            )
            if index < rows.count - 1 {
                addSeparator()
            }
        }
    }

    private func addRow(
        _ row: [String],
        widths: [CGFloat],
        columns: Int,
        font: UIFont,
        background: UIColor?
    ) {
        let rowStack = UIStackView()
        rowStack.axis = .horizontal
        rowStack.alignment = .top
        rowStack.spacing = 0

        for index in 0..<columns {
            let cell = UIView()
            cell.translatesAutoresizingMaskIntoConstraints = false
            cell.backgroundColor = background

            let label = UILabel()
            label.text = index < row.count ? row[index] : ""
            label.font = font
            label.textColor = style.textColor
            label.numberOfLines = 0
            label.translatesAutoresizingMaskIntoConstraints = false
            cell.addSubview(label)

            NSLayoutConstraint.activate([
                cell.widthAnchor.constraint(equalToConstant: widths[index]),
                label.topAnchor.constraint(equalTo: cell.topAnchor, constant: 8),
                label.bottomAnchor.constraint(equalTo: cell.bottomAnchor, constant: -8),
                label.leadingAnchor.constraint(equalTo: cell.leadingAnchor, constant: 8),
                label.trailingAnchor.constraint(equalTo: cell.trailingAnchor, constant: -8),
            ])

            rowStack.addArrangedSubview(cell)
        }

        rowsStack.addArrangedSubview(rowStack)
    }

    private func addSeparator() {
        let line = UIView()
        line.backgroundColor = style.borderColor
        line.translatesAutoresizingMaskIntoConstraints = false
        line.heightAnchor.constraint(equalToConstant: 1).isActive = true
        rowsStack.addArrangedSubview(line)
    }

    private static func bold(_ font: UIFont) -> UIFont {
        let descriptor = font.fontDescriptor.withSymbolicTraits(
            font.fontDescriptor.symbolicTraits.union(.traitBold)
        )
        guard let descriptor else { return font }
        return UIFont(descriptor: descriptor, size: font.pointSize)
    }
}
#endif
