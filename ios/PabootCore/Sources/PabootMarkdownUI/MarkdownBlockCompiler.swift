#if canImport(UIKit)
import Markdown
import UIKit

/// A pre-compiled, flat render unit produced from a Markdown document.
///
/// Prose blocks (headings, paragraphs, lists, blockquotes) are coalesced into
/// single `NSAttributedString` runs so UIKit renders them with 1 `UILabel`
/// instead of dozens of nested `UIStackView`s.
public enum MarkdownCompiledBlock {
    case richText(NSAttributedString)
    case code(code: String, language: String?, highlighted: NSAttributedString)
    case table(headers: [String], rows: [[String]], columnWidths: [CGFloat], height: CGFloat)
    case rule
}

/// Compiles Markdown source into cached, flat `MarkdownCompiledBlock` arrays.
public enum MarkdownBlockCompiler {
    private final class CompiledBox {
        let blocks: [MarkdownCompiledBlock]
        init(_ blocks: [MarkdownCompiledBlock]) { self.blocks = blocks }
    }

    private static let cache: NSCache<NSString, CompiledBox> = {
        let cache = NSCache<NSString, CompiledBox>()
        cache.countLimit = 256
        return cache
    }()

    /// - Parameter maxRichTextChars: When > 0, splits long consecutive prose runs at
    ///   top-level block boundaries once the chunk reaches this character threshold so
    ///   a giant essay becomes multiple lightweight `UITableViewCell` rows.
    public static func compile(
        _ markdown: String,
        style: MarkdownUIStyle,
        maxRichTextChars: Int = 0
    ) -> [MarkdownCompiledBlock] {
        guard !markdown.isEmpty else { return [] }
        let cacheKey = "\(maxRichTextChars)|\(Int((style.bodyFont.pointSize * 10).rounded()))|\(markdown)" as NSString
        if let cached = cache.object(forKey: cacheKey) {
            return cached.blocks
        }

        let document = Document(parsing: markdown)
        var builder = Builder(style: style, maxRichTextChars: maxRichTextChars)
        for child in document.children {
            builder.appendTopLevel(child)
        }
        let result = builder.finish()
        cache.setObject(CompiledBox(result), forKey: cacheKey)
        return result
    }

    private struct Builder {
        let style: MarkdownUIStyle
        let maxRichTextChars: Int

        private var output: [MarkdownCompiledBlock] = []
        private var currentText = NSMutableAttributedString()
        private var fontCache: [String: UIFont] = [:]

        init(style: MarkdownUIStyle, maxRichTextChars: Int) {
            self.style = style
            self.maxRichTextChars = maxRichTextChars
        }

        mutating func appendTopLevel(_ markup: Markup) {
            if let code = markup as? CodeBlock {
                flushText()
                emitCode(code: code.code, language: code.language)
                return
            }
            if let html = markup as? HTMLBlock {
                flushText()
                emitCode(code: html.rawHTML, language: "html")
                return
            }
            if let table = markup as? Table {
                flushText()
                emitTable(table)
                return
            }
            if markup is ThematicBreak {
                flushText()
                output.append(.rule)
                return
            }

            appendProseBlock(markup, indent: 0, quotePrefix: false)
            if maxRichTextChars > 0, currentText.length >= maxRichTextChars {
                flushText()
            }
        }

        mutating func finish() -> [MarkdownCompiledBlock] {
            flushText()
            return output
        }

        private mutating func flushText() {
            guard currentText.length > 0 else { return }
            // Strip the trailing newline between flushed chunks and clear bottom paragraph
            // spacing on the final paragraph so cell padding stays crisp.
            let nsString = currentText.string as NSString
            if nsString.hasSuffix("\n") {
                currentText.deleteCharacters(in: NSRange(location: currentText.length - 1, length: 1))
            }
            if currentText.length > 0 {
                let lastRange = (currentText.string as NSString).paragraphRange(
                    for: NSRange(location: currentText.length - 1, length: 0)
                )
                if let existing = currentText.attribute(
                    .paragraphStyle,
                    at: lastRange.location,
                    effectiveRange: nil
                ) as? NSParagraphStyle,
                   let mutable = existing.mutableCopy() as? NSMutableParagraphStyle {
                    mutable.paragraphSpacing = 0
                    currentText.addAttribute(.paragraphStyle, value: mutable, range: lastRange)
                }
                output.append(.richText(currentText.copy() as! NSAttributedString))
            }
            currentText = NSMutableAttributedString()
        }

        private mutating func emitCode(code: String, language: String?) {
            let trimmed = code.hasSuffix("\n") ? String(code.dropLast()) : code
            let highlighted = CodeHighlighter.highlight(
                trimmed,
                language: language,
                font: style.codeFont,
                textColor: style.secondaryTextColor,
                keywordColor: style.codeKeywordColor,
                stringColor: style.codeStringColor,
                numberColor: style.codeNumberColor,
                commentColor: style.codeCommentColor
            )
            output.append(.code(code: trimmed, language: language, highlighted: highlighted))
        }

        private mutating func emitTable(_ table: Table) {
            let headers: [String] = Array(table.head.cells.map { Self.plainText($0) })
            let rows: [[String]] = Array(table.body.rows.map { row in Array(row.cells.map { Self.plainText($0) }) })
            let columns = max(headers.count, rows.map(\.count).max() ?? 0)
            guard columns > 0 else { return }

            let headerFont = bold(style.bodyFont)
            var widths = Array(repeating: CGFloat(56), count: columns)
            for row in [headers] + rows {
                for index in 0..<columns {
                    let text = index < row.count ? row[index] : ""
                    let measured = (text as NSString)
                        .size(withAttributes: [.font: style.bodyFont])
                        .width
                    widths[index] = max(widths[index], min(200, ceil(measured) + 18))
                }
            }

            // Compute exact table height upfront from fixed column widths (independent of screen width).
            func rowHeight(_ row: [String], font: UIFont) -> CGFloat {
                var maxCellHeight: CGFloat = ceil(font.lineHeight)
                for index in 0..<columns {
                    let text = index < row.count ? row[index] : ""
                    guard !text.isEmpty else { continue }
                    let availWidth = max(widths[index] - 16, 1)
                    let rect = (text as NSString).boundingRect(
                        with: CGSize(width: availWidth, height: .greatestFiniteMagnitude),
                        options: [.usesLineFragmentOrigin, .usesFontLeading],
                        attributes: [.font: font],
                        context: nil
                    )
                    maxCellHeight = max(maxCellHeight, ceil(rect.height))
                }
                return maxCellHeight + 16
            }

            var totalHeight: CGFloat = 16 // outer top + bottom 8pt insets
            totalHeight += rowHeight(headers, font: headerFont)
            totalHeight += 1 // header separator
            for (index, row) in rows.enumerated() {
                totalHeight += rowHeight(row, font: style.bodyFont)
                if index < rows.count - 1 {
                    totalHeight += 1
                }
            }

            output.append(.table(
                headers: headers,
                rows: rows,
                columnWidths: widths,
                height: ceil(totalHeight)
            ))
        }

        private mutating func appendProseBlock(
            _ markup: Markup,
            indent: CGFloat,
            quotePrefix: Bool
        ) {
            if let heading = markup as? Heading {
                let font = headingFont(level: heading.level)
                let pStyle = makeParagraphStyle(
                    firstLineIndent: indent,
                    headIndent: indent,
                    spacingBefore: currentText.length == 0 ? 0 : 6,
                    spacingAfter: 4
                )
                let content = inline(
                    heading,
                    font: font,
                    color: quotePrefix ? style.secondaryTextColor : style.textColor,
                    paragraphStyle: pStyle
                )
                appendLine(content, quotePrefix: quotePrefix, paragraphStyle: pStyle)
                return
            }

            if let paragraph = markup as? Paragraph {
                let pStyle = makeParagraphStyle(
                    firstLineIndent: indent,
                    headIndent: indent,
                    spacingBefore: 0,
                    spacingAfter: 6
                )
                let content = inline(
                    paragraph,
                    font: style.bodyFont,
                    color: quotePrefix ? style.secondaryTextColor : style.textColor,
                    paragraphStyle: pStyle
                )
                appendLine(content, quotePrefix: quotePrefix, paragraphStyle: pStyle)
                return
            }

            if let quote = markup as? BlockQuote {
                for child in quote.children {
                    appendProseBlock(child, indent: indent + 12, quotePrefix: true)
                }
                return
            }

            if let list = markup as? UnorderedList {
                appendList(list, ordered: false, indent: indent, quotePrefix: quotePrefix)
                return
            }

            if let list = markup as? OrderedList {
                appendList(list, ordered: true, indent: indent, quotePrefix: quotePrefix)
                return
            }

            if let code = markup as? CodeBlock {
                flushText()
                emitCode(code: code.code, language: code.language)
                return
            }

            if let table = markup as? Table {
                flushText()
                emitTable(table)
                return
            }

            if markup is ThematicBreak {
                flushText()
                output.append(.rule)
                return
            }

            for child in markup.children {
                appendProseBlock(child, indent: indent, quotePrefix: quotePrefix)
            }
        }

        private mutating func appendList(
            _ list: Markup,
            ordered: Bool,
            indent: CGFloat,
            quotePrefix: Bool
        ) {
            var index = ordered ? ((list as? OrderedList)?.startIndex ?? 1) : 1
            for item in list.children {
                let marker = ordered ? "\(index)." : "•"
                let markerWidth: CGFloat = ordered ? max(22, CGFloat(marker.count) * 8 + 8) : 16
                let tabLocation = indent + markerWidth

                var firstParagraphEmitted = false
                for child in item.children {
                    if let paragraph = child as? Paragraph, !firstParagraphEmitted {
                        firstParagraphEmitted = true
                        let pStyle = makeParagraphStyle(
                            firstLineIndent: indent,
                            headIndent: tabLocation,
                            spacingBefore: 0,
                            spacingAfter: 4,
                            tabStop: tabLocation
                        )
                        let line = NSMutableAttributedString(
                            string: "\(marker)\t",
                            attributes: [
                                .font: style.bodyFont,
                                .foregroundColor: style.secondaryTextColor,
                                .paragraphStyle: pStyle,
                            ]
                        )
                        line.append(
                            inline(
                                paragraph,
                                font: style.bodyFont,
                                color: quotePrefix ? style.secondaryTextColor : style.textColor,
                                paragraphStyle: pStyle
                            )
                        )
                        appendLine(line, quotePrefix: quotePrefix, paragraphStyle: pStyle)
                    } else {
                        appendProseBlock(child, indent: tabLocation, quotePrefix: quotePrefix)
                    }
                }
                index += 1
            }
        }

        private mutating func appendLine(
            _ attributed: NSAttributedString,
            quotePrefix: Bool,
            paragraphStyle: NSParagraphStyle
        ) {
            guard attributed.length > 0 else { return }
            if quotePrefix {
                currentText.append(
                    NSAttributedString(
                        string: "▎ ",
                        attributes: [
                            .font: style.bodyFont,
                            .foregroundColor: style.borderColor,
                            .paragraphStyle: paragraphStyle,
                        ]
                    )
                )
            }
            currentText.append(attributed)
            currentText.append(
                NSAttributedString(
                    string: "\n",
                    attributes: [
                        .font: style.bodyFont,
                        .paragraphStyle: paragraphStyle,
                    ]
                )
            )
        }

        private func makeParagraphStyle(
            firstLineIndent: CGFloat,
            headIndent: CGFloat,
            spacingBefore: CGFloat,
            spacingAfter: CGFloat,
            tabStop: CGFloat? = nil
        ) -> NSParagraphStyle {
            let paragraph = NSMutableParagraphStyle()
            paragraph.lineSpacing = 2.5
            paragraph.firstLineHeadIndent = firstLineIndent
            paragraph.headIndent = headIndent
            paragraph.paragraphSpacingBefore = spacingBefore
            paragraph.paragraphSpacing = spacingAfter
            if let tabStop {
                paragraph.tabStops = [NSTextTab(textAlignment: .left, location: tabStop)]
            }
            return paragraph
        }

        private func headingFont(level: Int) -> UIFont {
            guard !style.headingFonts.isEmpty else { return style.bodyFont }
            let index = min(max(level - 1, 0), style.headingFonts.count - 1)
            return style.headingFonts[index]
        }

        private mutating func inline(
            _ markup: Markup,
            font: UIFont,
            color: UIColor,
            paragraphStyle: NSParagraphStyle,
            extra: [NSAttributedString.Key: Any] = [:]
        ) -> NSAttributedString {
            let result = NSMutableAttributedString()

            for child in markup.children {
                if let text = child as? Text {
                    result.append(
                        NSAttributedString(
                            string: text.string,
                            attributes: attributes(
                                font: font,
                                color: color,
                                paragraphStyle: paragraphStyle,
                                extra: extra
                            )
                        )
                    )
                } else if let emphasis = child as? Emphasis {
                    result.append(
                        inline(
                            emphasis,
                            font: italic(font),
                            color: color,
                            paragraphStyle: paragraphStyle,
                            extra: extra
                        )
                    )
                } else if let strong = child as? Strong {
                    result.append(
                        inline(
                            strong,
                            font: bold(font),
                            color: color,
                            paragraphStyle: paragraphStyle,
                            extra: extra
                        )
                    )
                } else if let code = child as? InlineCode {
                    var codeExtra = extra
                    codeExtra[.backgroundColor] = style.codeBackgroundColor
                    result.append(
                        NSAttributedString(
                            string: code.code,
                            attributes: attributes(
                                font: style.codeFont,
                                color: color,
                                paragraphStyle: paragraphStyle,
                                extra: codeExtra
                            )
                        )
                    )
                } else if let link = child as? Link {
                    var linkExtra = extra
                    if let destination = link.destination, let url = URL(string: destination) {
                        linkExtra[.link] = url
                    }
                    linkExtra[.underlineStyle] = NSUnderlineStyle.single.rawValue
                    result.append(
                        inline(
                            link,
                            font: font,
                            color: style.accentColor,
                            paragraphStyle: paragraphStyle,
                            extra: linkExtra
                        )
                    )
                } else if child is SoftBreak {
                    result.append(
                        NSAttributedString(
                            string: " ",
                            attributes: attributes(
                                font: font,
                                color: color,
                                paragraphStyle: paragraphStyle,
                                extra: extra
                            )
                        )
                    )
                } else if child is LineBreak {
                    result.append(
                        NSAttributedString(
                            string: "\n",
                            attributes: attributes(
                                font: font,
                                color: color,
                                paragraphStyle: paragraphStyle,
                                extra: extra
                            )
                        )
                    )
                } else if let strike = child as? Strikethrough {
                    var strikeExtra = extra
                    strikeExtra[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
                    result.append(
                        inline(
                            strike,
                            font: font,
                            color: color,
                            paragraphStyle: paragraphStyle,
                            extra: strikeExtra
                        )
                    )
                } else if let image = child as? Image {
                    result.append(
                        inline(
                            image,
                            font: font,
                            color: color,
                            paragraphStyle: paragraphStyle,
                            extra: extra
                        )
                    )
                } else if let html = child as? InlineHTML {
                    result.append(
                        NSAttributedString(
                            string: html.rawHTML,
                            attributes: attributes(
                                font: font,
                                color: color,
                                paragraphStyle: paragraphStyle,
                                extra: extra
                            )
                        )
                    )
                } else {
                    result.append(
                        inline(
                            child,
                            font: font,
                            color: color,
                            paragraphStyle: paragraphStyle,
                            extra: extra
                        )
                    )
                }
            }

            return result
        }

        private func attributes(
            font: UIFont,
            color: UIColor,
            paragraphStyle: NSParagraphStyle,
            extra: [NSAttributedString.Key: Any]
        ) -> [NSAttributedString.Key: Any] {
            var attrs: [NSAttributedString.Key: Any] = [
                .font: font,
                .foregroundColor: color,
                .paragraphStyle: paragraphStyle,
            ]
            if !extra.isEmpty {
                attrs.merge(extra) { _, new in new }
            }
            return attrs
        }

        private mutating func italic(_ font: UIFont) -> UIFont {
            variant(font, traits: .traitItalic)
        }

        private mutating func bold(_ font: UIFont) -> UIFont {
            variant(font, traits: .traitBold)
        }

        private mutating func variant(
            _ font: UIFont,
            traits: UIFontDescriptor.SymbolicTraits
        ) -> UIFont {
            let key = "\(font.fontName)#\(font.pointSize)#\(traits.rawValue)"
            if let cached = fontCache[key] { return cached }
            let descriptor = font.fontDescriptor.withSymbolicTraits(
                font.fontDescriptor.symbolicTraits.union(traits)
            )
            let resolved = descriptor.map { UIFont(descriptor: $0, size: font.pointSize) } ?? font
            fontCache[key] = resolved
            return resolved
        }

        private static func plainText(_ markup: Markup) -> String {
            var result = ""
            for child in markup.children {
                if let text = child as? Text {
                    result += text.string
                } else if let code = child as? InlineCode {
                    result += code.code
                } else if child is SoftBreak {
                    result += " "
                } else if child is LineBreak {
                    result += "\n"
                } else {
                    result += plainText(child)
                }
            }
            return result
        }
    }
}
#endif
