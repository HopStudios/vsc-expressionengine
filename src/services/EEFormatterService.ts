import * as vscode from 'vscode';

/**
 * Interface for EE tag match results
 */
interface EETagMatch {
    fullMatch: string;
    content: string;
    isClosing: boolean;
    isPair: boolean;
    lineSpan: number;
    startPos: number;
    endPos: number;
}

/**
 * Interface for closing tag information
 */
interface ClosingTagInfo {
    lineIndex: number;
    startPos: number;
    endPos: number;
    content: string;
}

/**
 * Interface for formatting result
 */
interface FormatResult {
    formattedLines: string[];
    skipLines: number;
}

/**
 * ExpressionEngine Code Formatter Service
 *
 * Provides formatting capabilities for ExpressionEngine tags within HTML documents.
 * Handles attribute wrapping, indentation, and nested tag structures.
 *
 * Key Features:
 * - Brace counting algorithm for accurate EE tag detection
 * - Assignment state tracking for proper attribute parsing
 * - HTML structure parsing for correct indentation
 * - Context-aware indentation calculation
 * - Support for nested EE tags and complex HTML structures
 */
export default class EEFormatterService implements vscode.DocumentFormattingEditProvider {

    /**
     * Provides document formatting edits for ExpressionEngine tags
     *
     * @param document - The document to format
     * @param options - VS Code formatting options (indentation, etc.)
     * @param token - Cancellation token for long-running operations
     * @returns Promise resolving to array of text edits, or undefined if no changes needed
     */
    public provideDocumentFormattingEdits(
        document: vscode.TextDocument,
        options: vscode.FormattingOptions,
        token: vscode.CancellationToken
    ): vscode.ProviderResult<vscode.TextEdit[]> {

        const edits: vscode.TextEdit[] = [];
        const text = document.getText();
        const lines = text.split('\n');

        // Get EE formatting configuration
        const config = vscode.workspace.getConfiguration('ee.format');
        const wrapAttributes = config.get<string>('wrapAttributes', 'auto');

        // Use indentation from editor (Tab Size, Insert Spaces) or ee.format override
        const insertSpaces = config.has('insertSpaces') ? config.get<boolean>('insertSpaces')! : options.insertSpaces;
        const tabSize = config.has('tabSize') ? config.get<number>('tabSize')! : options.tabSize;
        const indentChar = insertSpaces ? ' '.repeat(tabSize) : '\t';

        let inHTMLComment = false;
        let inEEComment = false;
        let inPHP = false;
        let i = 0;
        while (i < lines.length) {
            // Check for cancellation
            if (token.isCancellationRequested) {
                return [];
            }

            const line = lines[i];

            // Update comment state for next line (before we process)
            const nextCommentState = this.updateCommentState(line, inHTMLComment, inEEComment);
            const nextInPHP = this.updatePHPState(line, inPHP);

            // Skip lines that are inside a comment or PHP block (from previous line)
            if (inHTMLComment || inEEComment || inPHP) {
                inHTMLComment = nextCommentState.inHTMLComment;
                inEEComment = nextCommentState.inEEComment;
                inPHP = nextInPHP;
                i++;
                continue;
            }

            // Find EE tags, skipping any that are inside comments or PHP on this line
            let searchStart = 0;
            let eeTagMatch = this.findEETag(line, searchStart);
            while (eeTagMatch && (
                this.isInsideCommentAtPosition(line, eeTagMatch.startPos, inHTMLComment, inEEComment) ||
                this.isInsidePHPAtPosition(line, eeTagMatch.startPos, inPHP)
            )) {
                searchStart = eeTagMatch.endPos;
                eeTagMatch = this.findEETag(line, searchStart);
            }

            // Update comment and PHP state for next iteration
            inHTMLComment = nextCommentState.inHTMLComment;
            inEEComment = nextCommentState.inEEComment;
            inPHP = nextInPHP;

            if (eeTagMatch) {
                const result = this.formatEETag(
                    eeTagMatch,
                    lines,
                    i,
                    indentChar,
                    tabSize,
                    wrapAttributes
                );

                if (result.formattedLines.length > 1) {
                    // Check if this is a paired tag that spans multiple lines
                    const { tagName } = this.parseEETagAttributes(eeTagMatch.content);
                    const closingTagInfo = this.findClosingTag(tagName, lines, i, eeTagMatch.endPos);

                    if (closingTagInfo) {
                        // Replace the entire paired tag section
                        const startLine = i;
                        const endLine = closingTagInfo.lineIndex;

                        // Update comment and PHP state for all skipped lines
                        for (let j = i; j <= endLine; j++) {
                            const nextState = this.updateCommentState(lines[j], inHTMLComment, inEEComment);
                            inHTMLComment = nextState.inHTMLComment;
                            inEEComment = nextState.inEEComment;
                            inPHP = this.updatePHPState(lines[j], inPHP);
                        }

                        edits.push(
                            vscode.TextEdit.replace(
                                new vscode.Range(
                                    document.positionAt(document.offsetAt(new vscode.Position(startLine, 0))),
                                    document.positionAt(document.offsetAt(new vscode.Position(endLine + 1, 0)))
                                ),
                                result.formattedLines.join('\n') + '\n'
                            )
                        );

                        i = endLine + 1;
                    } else {
                        // Single-line tag formatting
                        edits.push(
                            vscode.TextEdit.replace(
                                new vscode.Range(
                                    document.positionAt(document.offsetAt(new vscode.Position(i, 0))),
                                    document.positionAt(document.offsetAt(new vscode.Position(i + 1, 0)))
                                ),
                                result.formattedLines.join('\n') + '\n'
                            )
                        );

                        i++;
                    }
                } else {
                    i++;
                }
            } else {
                i++;
            }
        }

        return edits;
    }

    /**
     * Finds ExpressionEngine tags in a line using brace counting.
     * Ignores EE comments ({!-- ... --}).
     *
     * @param line - The line to search for EE tags
     * @param afterPos - Only consider tags starting at or after this position
     * @returns EETagMatch object if found, null otherwise
     */
    private findEETag(line: string, afterPos = 0): EETagMatch | null {
        // Handle nested braces in EE tags
        let braceCount = 0;
        let start = -1;
        let end = -1;

        for (let i = afterPos; i < line.length; i++) {
            if (line[i] === '{') {
                if (start === -1) {
                    start = i;
                }
                braceCount++;
            } else if (line[i] === '}') {
                braceCount--;
                if (braceCount === 0 && start !== -1) {
                    end = i;
                    break;
                }
            }
        }

        if (start !== -1 && end !== -1) {
            const fullMatch = line.substring(start, end + 1);
            const content = line.substring(start + 1, end);

            // Skip EE comments ({!-- ... --})
            if (content.startsWith('!--')) {
                return this.findEETag(line, end + 1);
            }

            // Check if it's a tag that can have attributes (exp: tags, pagination_links, etc.)
            const hasColon = content.includes(':');
            const hasAttributes = content.includes(' ') && content.includes('=');
            if ((hasColon || hasAttributes) && !content.startsWith('/')) {
                return {
                    fullMatch,
                    content,
                    isClosing: false,
                    isPair: true,
                    lineSpan: 1,
                    startPos: start,
                    endPos: end + 1
                };
            }
        }

        return null;
    }

    /**
     * Convert leading whitespace to the user's preferred indent (spaces or tabs).
     */
    private normalizeIndent(whitespace: string, indentChar: string, tabSize: number): string {
        let level = 0;
        let i = 0;
        while (i < whitespace.length) {
            if (whitespace[i] === '\t') {
                level++;
                i++;
            } else if (whitespace[i] === ' ') {
                let spaces = 0;
                while (i < whitespace.length && whitespace[i] === ' ') {
                    spaces++;
                    i++;
                }
                level += Math.max(1, Math.ceil(spaces / tabSize));
            } else {
                break;
            }
        }
        return indentChar.repeat(level);
    }

    /**
     * Formats an ExpressionEngine tag based on its type and attributes
     *
     * @param eeTagMatch - The matched EE tag information
     * @param lines - All document lines for context
     * @param currentLineIndex - Current line being processed
     * @param indentChar - Character(s) used for indentation
     * @param tabSize - Spaces per indent level (for normalizing)
     * @param wrapAttributes - Configuration for attribute wrapping
     * @returns FormatResult with formatted lines and skip count
     */
    private formatEETag(
        tagMatch: EETagMatch,
        lines: string[],
        startLineIndex: number,
        indentChar: string,
        tabSize: number,
        wrapAttributes: string
    ): { formattedLines: string[]; skipLines: number } {

        const line = lines[startLineIndex];
        const beforeTag = line.substring(0, tagMatch.startPos);
        const normalizedBeforeTag = this.normalizeIndent(beforeTag, indentChar, tabSize);
        const afterTag = line.substring(tagMatch.endPos);

        // Never wrap attributes for tags inside HTML attribute values - it would break the HTML
        if (beforeTag.endsWith('="') || beforeTag.endsWith("='")) {
            return { formattedLines: [line], skipLines: 0 };
        }

        // Never wrap attributes for tags inline within HTML content (e.g. <p>&copy; {current_time format="%Y"}</p>)
        if (beforeTag.includes('>')) {
            return { formattedLines: [line], skipLines: 0 };
        }

        // Never wrap attributes for tags inside HTML opening tags (e.g. <div class="x" {exp:tag ...} >)
        if (beforeTag.includes('<') && !beforeTag.includes('>')) {
            return { formattedLines: [line], skipLines: 0 };
        }

        // Calculate proper indentation from surrounding context (normalized to user settings)
        const contextIndent = this.calculateContextIndentation(lines, startLineIndex, indentChar, tabSize);

        // Extract attributes from the tag content
        const tagContent = tagMatch.content;
        const { tagName, attributes } = this.parseEETagAttributes(tagContent);

        if (wrapAttributes === 'preserve') {
            // Don't format if preserve is set
            return { formattedLines: [line], skipLines: 0 };
        }

        // For exp: tags, always format if they have attributes
        // For if/layout tags, never format (keep as single line - often used inline)
        // For other tags, use the wrap attributes setting
        const isExpTag = tagName.startsWith('exp:');
        const isIfTag = tagName === 'if' || tagName.startsWith('if:');
        // layout="path" parses as tagName "layout=\"path\"", so use startsWith
        const isLayoutTag = tagName.startsWith('layout');
        const shouldWrap = (isIfTag || isLayoutTag) ?
            false : // Never format if/layout tags
            (isExpTag ?
                (attributes.length > 0) : // Always format exp tags with attributes
                (attributes.length > 0 && (
                    wrapAttributes === 'force' ||
                    (wrapAttributes === 'force-expand-multiline' && attributes.length > 1) ||
                    (wrapAttributes === 'auto' && attributes.length > 1)
                )));

        if (!shouldWrap || attributes.length === 0) {
            return { formattedLines: [line], skipLines: 0 };
        }

        // Check if this is a paired tag that spans multiple lines
        const closingTagInfo = this.findClosingTag(tagName, lines, startLineIndex, tagMatch.endPos);

        if (closingTagInfo) {
            // When opening and closing are on the same line, afterTag must exclude the closing tag
            // to avoid duplicating it in the output
            const effectiveAfterTag = (startLineIndex === closingTagInfo.lineIndex)
                ? line.substring(tagMatch.endPos, closingTagInfo.startPos)
                : afterTag;

            // Format paired tag with content indentation
            const formattedLines = this.formatPairedEETag(
                lines,
                startLineIndex,
                closingTagInfo,
                indentChar,
                tabSize,
                tagName,
                attributes,
                normalizedBeforeTag,
                effectiveAfterTag,
                wrapAttributes
            );

            // Skip the lines that were processed
            return { formattedLines, skipLines: closingTagInfo.lineIndex - startLineIndex };
        } else {
            // Format single-line tag
            const formattedLines = this.formatSingleLineEETag(
                tagName,
                attributes,
                normalizedBeforeTag,
                afterTag,
                indentChar
            );
            return { formattedLines, skipLines: 0 };
        }
    }

    /**
     * Format a single-line EE tag
     */
    private formatSingleLineEETag(
        tagName: string,
        attributes: string[],
        beforeTag: string,
        afterTag: string,
        indentChar: string
    ): string[] {
        const formattedLines: string[] = [];

        // Opening tag with tag name
        formattedLines.push(`${beforeTag}{${tagName}`);

        // Attributes on separate lines
        for (const attribute of attributes) {
            formattedLines.push(`${beforeTag}${indentChar}${attribute}`);
        }

        // Closing brace
        formattedLines.push(`${beforeTag}}${afterTag}`);

        return formattedLines;
    }

    /**
     * Format a paired EE tag with content indentation
     */
    private formatPairedEETag(
        lines: string[],
        startLineIndex: number,
        closingTagInfo: ClosingTagInfo,
        indentChar: string,
        tabSize: number,
        tagName: string,
        attributes: string[],
        openingIndent: string,
        afterTag: string,
        wrapAttributes: string
    ): string[] {
        const formattedLines: string[] = [];

        // Opening tag with tag name (openingIndent already normalized)
        formattedLines.push(`${openingIndent}{${tagName}`);

        // Attributes on separate lines
        for (const attribute of attributes) {
            formattedLines.push(`${openingIndent}${indentChar}${attribute}`);
        }

        // Closing brace of opening tag
        formattedLines.push(`${openingIndent}}${afterTag}`);

        // Add content between tags, preserving relative indentation structure
        const contentLines = [];
        const contentStart = startLineIndex + 1;
        const contentEnd = closingTagInfo.lineIndex;
        const isAlreadyFormatted = this.isAlreadyFormattedContent(lines, contentStart, contentEnd);

        if (isAlreadyFormatted) {
            // Preserve structure but normalize indentation to user settings
            for (let i = contentStart; i < contentEnd; i++) {
                const contentLine = lines[i];
                if (contentLine.trim()) {
                    const leading = contentLine.substring(0, contentLine.length - contentLine.trimStart().length);
                    const normalized = this.normalizeIndent(leading, indentChar, tabSize);
                    contentLines.push(`${normalized}${contentLine.trim()}`);
                } else {
                    contentLines.push(contentLine);
                }
            }
        } else {
            const htmlStructure = this.parseHTMLStructure(lines, contentStart, contentEnd);
            for (let i = contentStart; i < contentEnd; i++) {
                const contentLine = lines[i];
                if (contentLine.trim()) {
                    const trimmedContent = contentLine.trim();
                    const indentLevel = htmlStructure.get(i) || 0;

                    const baseIndent = openingIndent + indentChar;
                    const finalIndent = baseIndent + indentChar.repeat(indentLevel);

                    contentLines.push(`${finalIndent}${trimmedContent}`);
                } else {
                    contentLines.push(contentLine);
                }
            }
        }

        // Process any nested EE tags in the content (skip when already formatted)
        const processedContentLines = isAlreadyFormatted
            ? contentLines
            : this.processNestedEETags(contentLines, indentChar, tabSize, wrapAttributes);
        formattedLines.push(...processedContentLines);

        // Add closing tag with proper indentation
        const closingLine = lines[closingTagInfo.lineIndex];
        const closingAfterTag = closingLine.substring(closingTagInfo.endPos);
        formattedLines.push(`${openingIndent}{${closingTagInfo.content}}${closingAfterTag}`);

        return formattedLines;
    }

    /**
     * Find the closing tag for a paired EE tag.
     * Uses depth counting to correctly match nested tags of the same type.
     * Searches from the current line (including same-line closing tags).
     *
     * @param openingTagEndPos - When the opening tag is on startLineIndex, search only after this position
     */
    private findClosingTag(
        tagName: string,
        lines: string[],
        startLineIndex: number,
        openingTagEndPos?: number
    ): ClosingTagInfo | null {
        const escapedTagName = tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const openingRegex = new RegExp(`\\{${escapedTagName}(?:\\s|\\})`);
        const closingRegex = new RegExp(`\\{\\s*/${escapedTagName}\\s*\\}`);

        let depth = 1;

        for (let i = startLineIndex; i < lines.length; i++) {
            const line = lines[i];
            const searchStart = (i === startLineIndex && openingTagEndPos !== undefined)
                ? openingTagEndPos
                : 0;
            const searchLine = line.substring(searchStart);

            let pos = 0;
            while (pos < searchLine.length) {
                const openMatch = searchLine.substring(pos).match(openingRegex);
                const closeMatch = searchLine.substring(pos).match(closingRegex);

                const openIndex = openMatch ? pos + (openMatch.index ?? -1) : -1;
                const closeIndex = closeMatch ? pos + (closeMatch.index ?? -1) : -1;

                if (closeIndex >= 0 && (openIndex < 0 || closeIndex < openIndex)) {
                    depth--;
                    if (depth === 0) {
                        const absStart = searchStart + closeIndex;
                        const absEnd = absStart + closeMatch![0].length;
                        return {
                            lineIndex: i,
                            startPos: absStart,
                            endPos: absEnd,
                            content: closeMatch![0].slice(1, -1).trim()
                        };
                    }
                    pos = closeIndex + closeMatch![0].length;
                } else if (openIndex >= 0) {
                    depth++;
                    pos = openIndex + openMatch![0].length;
                } else {
                    break;
                }
            }
        }

        return null;
    }

    /**
     * Parses EE tag attributes while preserving quoted values and assignments
     *
     * @param tagContent - The content inside the EE tag braces
     * @returns Object containing tag name and array of attributes
     */
    private parseEETagAttributes(tagContent: string): { tagName: string; attributes: string[] } {
        const attributes: string[] = [];

        // Split by spaces but preserve quoted values and attribute assignments
        const parts = this.splitPreservingQuotesAndAssignments(tagContent);

        // First part is the tag name, rest are attributes
        const tagName = parts[0] || '';

        for (let i = 1; i < parts.length; i++) {
            const trimmed = parts[i].trim();
            if (trimmed) {
                attributes.push(trimmed);
            }
        }

        return { tagName, attributes };
    }

    /**
     * Split string preserving quoted values and attribute assignments
     * @param str String to split
     * @returns Array of parts
     */
    private splitPreservingQuotesAndAssignments(str: string): string[] {
        const parts: string[] = [];
        let current = '';
        let inQuotes = false;
        let quoteChar = '';
        let inAssignment = false;

        for (let i = 0; i < str.length; i++) {
            const char = str[i];

            if (!inQuotes && (char === '"' || char === "'")) {
                inQuotes = true;
                quoteChar = char;
                current += char;
            } else if (inQuotes && char === quoteChar) {
                inQuotes = false;
                quoteChar = '';
                current += char;
                // If we were in an assignment and just closed quotes, we're done
                if (inAssignment) {
                    inAssignment = false;
                }
            } else if (!inQuotes && char === '=') {
                // This is an assignment operator, keep it with current part
                current += char;
                inAssignment = true;
            } else if (!inQuotes && char === ' ') {
                if (inAssignment) {
                    // We're in an assignment, keep the space
                    current += char;
                } else {
                    // Check if the next non-space character is =
                    const remaining = str.substring(i + 1).trim();
                    if (remaining.startsWith('=')) {
                        // This space is before an assignment, keep it
                        current += char;
                    } else {
                        // Regular space separator
                if (current.trim()) {
                    parts.push(current.trim());
                    current = '';
                        }
                    }
                }
            } else {
                current += char;
            }
        }

        if (current.trim()) {
            parts.push(current.trim());
        }

        return parts;
    }

    /**
     * Check if a position is inside an HTML or EE comment.
     * Scans from the start of the line to the given position.
     *
     * @param line - The line content
     * @param position - Position to check
     * @param startInHTMLComment - Whether we're inside HTML comment at line start (from previous lines)
     * @param startInEEComment - Whether we're inside EE comment at line start (from previous lines)
     * @returns True if position is inside a comment
     */
    private isInsideCommentAtPosition(
        line: string,
        position: number,
        startInHTMLComment: boolean,
        startInEEComment: boolean
    ): boolean {
        let inHTML = startInHTMLComment;
        let inEE = startInEEComment;
        let i = 0;
        while (i < position && i < line.length) {
            if (line.substring(i).startsWith('<!--')) {
                inHTML = true;
                i += 4;
            } else if (line.substring(i).startsWith('-->')) {
                inHTML = false;
                i += 3;
            } else if (line.substring(i).startsWith('{!--')) {
                inEE = true;
                i += 4;
            } else if (line.substring(i).startsWith('--}')) {
                inEE = false;
                i += 3;
            } else {
                i++;
            }
        }
        return inHTML || inEE;
    }

    /**
     * Update comment state by scanning a line. Returns the state at the end of the line.
     */
    private updateCommentState(
        line: string,
        inHTMLComment: boolean,
        inEEComment: boolean
    ): { inHTMLComment: boolean; inEEComment: boolean } {
        let i = 0;
        while (i < line.length) {
            if (line.substring(i).startsWith('<!--')) {
                inHTMLComment = true;
                i += 4;
            } else if (line.substring(i).startsWith('-->')) {
                inHTMLComment = false;
                i += 3;
            } else if (line.substring(i).startsWith('{!--')) {
                inEEComment = true;
                i += 4;
            } else if (line.substring(i).startsWith('--}')) {
                inEEComment = false;
                i += 3;
            } else {
                i++;
            }
        }
        return { inHTMLComment, inEEComment };
    }

    /**
     * Update PHP block state by scanning a line. Returns whether we're inside PHP at end of line.
     */
    private updatePHPState(line: string, inPHP: boolean): boolean {
        let i = 0;
        while (i < line.length) {
            if (line.substring(i).startsWith('<?php') || line.substring(i).startsWith('<?=')) {
                inPHP = true;
                i += (line.substring(i).startsWith('<?=') ? 3 : 5);
            } else if (line.substring(i).startsWith('<?')) {
                inPHP = true;
                i += 2;
            } else if (line.substring(i).startsWith('?>')) {
                inPHP = false;
                i += 2;
            } else {
                i++;
            }
        }
        return inPHP;
    }

    /**
     * Check if a position is inside a PHP block on this line.
     */
    private isInsidePHPAtPosition(line: string, position: number, startInPHP: boolean): boolean {
        let inPHP = startInPHP;
        let i = 0;
        while (i < position && i < line.length) {
            if (line.substring(i).startsWith('<?php') || line.substring(i).startsWith('<?=')) {
                inPHP = true;
                i += (line.substring(i).startsWith('<?=') ? 3 : 5);
            } else if (line.substring(i).startsWith('<?')) {
                inPHP = true;
                i += 2;
            } else if (line.substring(i).startsWith('?>')) {
                inPHP = false;
                i += 2;
            } else {
                i++;
            }
        }
        return inPHP;
    }

    /**
     * Calculate proper indentation based on surrounding context
     * @param lines All lines in the document
     * @param currentLineIndex Current line index
     * @param indentChar Character(s) to use for indentation
     * @returns Proper indentation string
     */
    private calculateContextIndentation(lines: string[], currentLineIndex: number, indentChar: string, tabSize: number): string {
        for (let i = currentLineIndex - 1; i >= 0; i--) {
            const line = lines[i];
            const trimmedLine = line.trim();

            if (!trimmedLine || trimmedLine.startsWith('<!--')) {
                continue;
            }

            if (this.isOpeningEEBlock(trimmedLine)) {
                const blockIndent = line.substring(0, line.length - line.trimStart().length);
                return this.normalizeIndent(blockIndent, indentChar, tabSize) + indentChar;
            }

            if (this.isOpeningHTMLTag(trimmedLine)) {
                const htmlIndent = line.substring(0, line.length - line.trimStart().length);
                return this.normalizeIndent(htmlIndent, indentChar, tabSize) + indentChar;
            }

            if (trimmedLine) {
                const baseIndent = line.substring(0, line.length - line.trimStart().length);
                return this.normalizeIndent(baseIndent, indentChar, tabSize);
            }
        }

        return '';
    }

    /**
     * Check if a line contains an opening EE block
     * @param trimmedLine The trimmed line content
     * @returns True if it's an opening EE block
     */
    private isOpeningEEBlock(trimmedLine: string): boolean {
        // Check for various EE opening blocks
        const openingBlocks = [
            '{if ',
            '{if:',
            '{exp:',
            '{layout:',
            '{embed:',
            '{path:',
            '{route:',
            '{redirect:',
            '{related_entries',
            '{categories',
            '{paginate',
            '{feed_items',
            '{first_page',
            '{previous_page',
            '{page',
            '{next_page',
            '{last_page',
            '{pagination_links'
        ];

        return openingBlocks.some(block => trimmedLine.startsWith(block));
    }

    /**
     * Check if a line contains an opening HTML tag
     * @param trimmedLine The trimmed line content
     * @returns True if it's an opening HTML tag
     */
    private isOpeningHTMLTag(trimmedLine: string): boolean {
        // Check for HTML opening tags (not self-closing)
        const htmlOpeningTags = [
            '<div',
            '<section',
            '<article',
            '<header',
            '<footer',
            '<main',
            '<aside',
            '<nav',
            '<ul',
            '<ol',
            '<li',
            '<p',
            '<h1',
            '<h2',
            '<h3',
            '<h4',
            '<h5',
            '<h6',
            '<form',
            '<fieldset',
            '<table',
            '<thead',
            '<tbody',
            '<tr',
            '<td',
            '<th'
        ];

        return htmlOpeningTags.some(tag => trimmedLine.startsWith(tag) && !trimmedLine.endsWith('/>'));
    }


    /**
     * Check if content appears to be already formatted (multi-line EE tag with attributes on separate lines).
     * When true, we preserve the original indentation instead of recalculating.
     */
    private isAlreadyFormattedContent(lines: string[], start: number, end: number): boolean {
        for (let i = start; i < end; i++) {
            const trimmed = lines[i].trim();
            if (!trimmed) continue;
            // Line that's just opening tag (no attributes, no closing }) - start of multi-line formatted block
            if (/^\{[a-zA-Z0-9_:]+\s*$/.test(trimmed) && !trimmed.includes('}')) {
                return true;
            }
        }
        return false;
    }

    /**
     * Parse HTML structure and return indentation levels for each line
     * Handles both HTML tags and EE blocks (if, exp:, etc.) for correct nesting
     *
     * @param lines All lines in the document
     * @param startLine Start line index (inclusive)
     * @param endLine End line index (exclusive)
     * @returns Map of line index to indentation level
     */
    private parseHTMLStructure(lines: string[], startLine: number, endLine: number): Map<number, number> {
        const indentMap = new Map<number, number>();
        const tagStack: Array<{ tagName: string; lineIndex: number; indentLevel: number }> = [];
        const eeTagStack: Array<{ tagName: string; lineIndex: number; indentLevel: number }> = [];
        let currentIndentLevel = 0;

        for (let i = startLine; i < endLine; i++) {
            const line = lines[i];
            const trimmedLine = line.trim();

            if (!trimmedLine) {
                continue; // Skip empty lines
            }

            // Check for closing EE tag first (before opening, so we pop then potentially push)
            const closingEETag = this.matchClosingEETag(trimmedLine);
            if (closingEETag) {
                // Find matching opening EE tag in stack
                for (let j = eeTagStack.length - 1; j >= 0; j--) {
                    if (eeTagStack[j].tagName === closingEETag) {
                        indentMap.set(i, eeTagStack[j].indentLevel);
                        currentIndentLevel = eeTagStack[j].indentLevel;
                        eeTagStack.splice(j, 1);
                        break;
                    }
                }
                continue;
            }

            // Check for opening EE block ({if }, {exp:}, etc.) - creates indent for content inside
            const openingEETag = this.matchOpeningEETag(trimmedLine);
            if (openingEETag) {
                indentMap.set(i, currentIndentLevel);
                eeTagStack.push({
                    tagName: openingEETag,
                    lineIndex: i,
                    indentLevel: currentIndentLevel
                });
                currentIndentLevel++;
                continue;
            }

            // Check if it's a closing HTML tag
            if (trimmedLine.startsWith('</')) {
                const tagName = this.extractTagName(trimmedLine);

                // Find matching opening tag in stack
                for (let j = tagStack.length - 1; j >= 0; j--) {
                    if (tagStack[j].tagName === tagName) {
                        // Set indentation level for closing tag (same as opening)
                        indentMap.set(i, tagStack[j].indentLevel);

                        // Reset current indent level to the level of the closing tag
                        currentIndentLevel = tagStack[j].indentLevel;

                        // Remove from stack
                        tagStack.splice(j, 1);
                        break;
                    }
                }
            }
            // Check if it's an opening HTML tag (before self-closing - lines like <li>...<br /> have both)
            else if (trimmedLine.startsWith('<') && !trimmedLine.startsWith('<!--')) {
                const tagName = this.extractTagName(trimmedLine);

                // Void elements and self-closing tags (e.g. <br />) don't increase indent
                const voidElements = ['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'];
                const isVoidElement = voidElements.includes(tagName.toLowerCase());
                const isSelfClosingAtStart = /^<[^>]+\/>/.test(trimmedLine);

                // Don't push: void, self-contained, or line that starts with self-closing tag
                if (isVoidElement || isSelfClosingAtStart || trimmedLine.includes('</' + tagName + '>')) {
                    // Self-contained or void - use current level, don't increase for next
                    indentMap.set(i, currentIndentLevel);
                } else {
                    // Opening tag - set level and add to stack
                    indentMap.set(i, currentIndentLevel);

                    tagStack.push({
                        tagName,
                        lineIndex: i,
                        indentLevel: currentIndentLevel
                    });

                    // Increase indent level for next elements
                    currentIndentLevel++;
                }
            }
            // For other content (text, comments, EE tags that aren't block openers/closers), maintain current level
            else {
                indentMap.set(i, currentIndentLevel);
            }
        }

        return indentMap;
    }

    /**
     * Match opening EE block and return tag name if found
     * e.g. "{if count == 1}" -> "if", "{exp:channel:categories ...}" -> "exp:channel:categories"
     * Excludes {if:else} and {if:elseif} - they don't open new blocks
     */
    private matchOpeningEETag(trimmedLine: string): string | null {
        if (!this.isOpeningEEBlock(trimmedLine)) {
            return null;
        }
        // Exclude if:else and if:elseif - they're alternatives within an if block, not new blocks
        if (trimmedLine.startsWith('{if:else}') || trimmedLine.startsWith('{if:elseif')) {
            return null;
        }
        // Extract tag name: from { to first space or }
        const match = trimmedLine.match(/^\{([^}\s]+(?::[^}\s]+)*)/);
        return match ? match[1] : null;
    }

    /**
     * Match closing EE tag and return tag name if found.
     * Only matches when the line starts with the closing tag (avoids matching {/if} inside HTML).
     * e.g. "{/if}" -> "if", "{/exp:channel:categories}" -> "exp:channel:categories"
     */
    private matchClosingEETag(trimmedLine: string): string | null {
        const match = trimmedLine.match(/^\s*\{\s*\/([^}]+)\}/);
        return match ? match[1].trim() : null;
    }

    /**
     * Extract tag name from HTML tag
     * @param tag The HTML tag string
     * @returns Tag name
     */
    private extractTagName(tag: string): string {
        // Remove < and > or />
        const cleanTag = tag.replace(/^<\/?/, '').replace(/\/?>$/, '');
        // Extract tag name (before any attributes or spaces)
        const match = cleanTag.match(/^([^\s>]+)/);
        return match ? match[1] : cleanTag;
    }

    /**
     * Process nested EE tags within content lines
     * @param contentLines Array of content lines
     * @param indentChar Character(s) to use for indentation
     * @param wrapAttributes Wrap attributes setting
     * @returns Processed content lines with formatted EE tags
     */
    private processNestedEETags(contentLines: string[], indentChar: string, tabSize: number, wrapAttributes: string): string[] {
        const processedLines: string[] = [];
        let i = 0;

        while (i < contentLines.length) {
            const line = contentLines[i];
            const eeTagMatch = this.findEETag(line);

            if (eeTagMatch) {
                // Create a mock lines array for the nested processing
                const mockLines = contentLines.slice(i);
                const mockStartIndex = 0;

                const result = this.formatEETag(
                    eeTagMatch,
                    mockLines,
                    mockStartIndex,
                    indentChar,
                    tabSize,
                    wrapAttributes
                );

                if (result.formattedLines.length > 1) {
                    // Check if this is a paired tag
                    const { tagName } = this.parseEETagAttributes(eeTagMatch.content);
                    const closingTagInfo = this.findClosingTag(tagName, mockLines, mockStartIndex, eeTagMatch.endPos);

                    if (closingTagInfo) {
                        // Add the formatted lines
                        processedLines.push(...result.formattedLines);
                        // Skip the lines that were processed
                        i += closingTagInfo.lineIndex - mockStartIndex + 1;
                    } else {
                        // Single-line tag
                        processedLines.push(...result.formattedLines);
                        i++;
                    }
                } else {
                    processedLines.push(line);
                    i++;
                }
            } else {
                processedLines.push(line);
                i++;
            }
        }

        return processedLines;
    }
}

