import * as vscode from 'vscode';

export default class EEFormatterService implements vscode.DocumentFormattingEditProvider {

    /**
     * Format EE tags in the document
     * @param document The document to format
     * @param options Formatting options
     * @param token Cancellation token
     * @returns Array of text edits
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
        const indentSize = options.insertSpaces ? options.tabSize : 1;
        const indentChar = options.insertSpaces ? ' '.repeat(indentSize) : '\t';

        let i = 0;
        while (i < lines.length) {
            const line = lines[i];
            const eeTagMatch = this.findEETag(line);

            if (eeTagMatch) {
                const formattedLines = this.formatEETag(
                    eeTagMatch,
                    lines,
                    i,
                    indentChar,
                    wrapAttributes
                );

                if (formattedLines.length > 1) {
                    // Check if this is a paired tag that spans multiple lines
                    const closingTagInfo = this.findClosingTag(eeTagMatch.content, lines, i);

                    if (closingTagInfo) {
                        // Replace the entire paired tag section
                        const startLine = i;
                        const endLine = closingTagInfo.lineIndex;

                        edits.push(
                            vscode.TextEdit.replace(
                                new vscode.Range(
                                    document.positionAt(document.offsetAt(new vscode.Position(startLine, 0))),
                                    document.positionAt(document.offsetAt(new vscode.Position(endLine + 1, 0)))
                                ),
                                formattedLines.join('\n') + '\n'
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
                                formattedLines.join('\n') + '\n'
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
     * Find EE tag in a line
     * @param line The line to search
     * @returns EE tag match or null
     */
    private findEETag(line: string): EETagMatch | null {
        // Match EE tags: {exp:...} or {variable} or {/exp:...}
        const eeTagRegex = /\{([^}]+)\}/g;
        const match = eeTagRegex.exec(line);

        if (match) {
            const fullMatch = match[0];
            const content = match[1];

            // Check if it's a tag that can have attributes (exp: tags)
            if (content.includes(':') && !content.startsWith('/')) {
                return {
                    fullMatch,
                    content,
                    isClosing: false,
                    isPair: true,
                    lineSpan: 1,
                    startPos: match.index,
                    endPos: match.index + fullMatch.length
                };
            }
        }

        return null;
    }

    /**
     * Format an EE tag with proper attribute wrapping
     * @param tagMatch The EE tag match
     * @param lines All lines in the document
     * @param startLineIndex Starting line index
     * @param indentChar Character(s) to use for indentation
     * @param wrapAttributes Wrap attributes setting
     * @returns Array of formatted lines
     */
    private formatEETag(
        tagMatch: EETagMatch,
        lines: string[],
        startLineIndex: number,
        indentChar: string,
        wrapAttributes: string
    ): string[] {

        const line = lines[startLineIndex];
        const beforeTag = line.substring(0, tagMatch.startPos);
        const afterTag = line.substring(tagMatch.endPos);

        // Extract attributes from the tag content
        const tagContent = tagMatch.content;
        const attributes = this.parseEETagAttributes(tagContent);

        if (wrapAttributes === 'preserve') {
            // Don't format if preserve is set
            return [line];
        }

        // Determine if we should wrap attributes
        const shouldWrap = wrapAttributes === 'force' ||
                          (wrapAttributes === 'force-expand-multiline' && attributes.length > 1) ||
                          (wrapAttributes === 'auto' && this.shouldWrapAttributes(tagContent));

        if (!shouldWrap || attributes.length <= 1) {
            return [line];
        }

        // Check if this is a paired tag that spans multiple lines
        const closingTagInfo = this.findClosingTag(tagContent, lines, startLineIndex);

        if (closingTagInfo) {
            // Format paired tag with content indentation
            return this.formatPairedEETag(
                tagMatch,
                lines,
                startLineIndex,
                closingTagInfo,
                indentChar,
                attributes,
                beforeTag,
                afterTag
            );
        } else {
            // Format single-line tag
            return this.formatSingleLineEETag(
                attributes,
                beforeTag,
                afterTag,
                indentChar
            );
        }
    }

    /**
     * Format a single-line EE tag
     */
    private formatSingleLineEETag(
        attributes: string[],
        beforeTag: string,
        afterTag: string,
        indentChar: string
    ): string[] {
        const formattedLines: string[] = [];

        // Opening tag with first attribute
        formattedLines.push(`${beforeTag}{${attributes[0]}`);

        // Additional attributes on separate lines
        for (let i = 1; i < attributes.length; i++) {
            formattedLines.push(`${beforeTag}${indentChar}${attributes[i]}`);
        }

        // Closing brace
        formattedLines.push(`${beforeTag}}${afterTag}`);

        return formattedLines;
    }

    /**
     * Format a paired EE tag with content indentation
     */
    private formatPairedEETag(
        tagMatch: EETagMatch,
        lines: string[],
        startLineIndex: number,
        closingTagInfo: ClosingTagInfo,
        indentChar: string,
        attributes: string[],
        beforeTag: string,
        afterTag: string
    ): string[] {
        const formattedLines: string[] = [];

        // Opening tag with first attribute
        formattedLines.push(`${beforeTag}{${attributes[0]}`);

        // Additional attributes on separate lines
        for (let i = 1; i < attributes.length; i++) {
            formattedLines.push(`${beforeTag}${indentChar}${attributes[i]}`);
        }

        // Closing brace of opening tag
        formattedLines.push(`${beforeTag}}${afterTag}`);

        // Add indented content between tags
        for (let i = startLineIndex + 1; i < closingTagInfo.lineIndex; i++) {
            const contentLine = lines[i];
            if (contentLine.trim()) {
                formattedLines.push(`${beforeTag}${indentChar}${contentLine}`);
            } else {
                formattedLines.push(contentLine); // Preserve empty lines
            }
        }

        // Add closing tag with proper indentation
        const closingLine = lines[closingTagInfo.lineIndex];
        const closingBeforeTag = closingLine.substring(0, closingTagInfo.startPos);
        const closingAfterTag = closingLine.substring(closingTagInfo.endPos);
        formattedLines.push(`${closingBeforeTag}{${closingTagInfo.content}}${closingAfterTag}`);

        return formattedLines;
    }

    /**
     * Find the closing tag for a paired EE tag
     */
    private findClosingTag(
        openingContent: string,
        lines: string[],
        startLineIndex: number
    ): ClosingTagInfo | null {
        // Extract the tag name (e.g., "exp:channel:entries" from "exp:channel:entries channel=...")
        const tagName = openingContent.split(' ')[0];
        const closingTagPattern = `{/${tagName}}`;

        // Search for closing tag in subsequent lines
        for (let i = startLineIndex + 1; i < lines.length; i++) {
            const line = lines[i];
            const closingMatch = line.match(new RegExp(`(\\{[^}]*/${tagName}\\})`));

            if (closingMatch) {
                return {
                    lineIndex: i,
                    startPos: closingMatch.index!,
                    endPos: closingMatch.index! + closingMatch[0].length,
                    content: closingMatch[0].slice(1, -1) // Remove { and }
                };
            }
        }

        return null;
    }

    /**
     * Parse EE tag attributes
     * @param tagContent The content inside the EE tag braces
     * @returns Array of attribute strings
     */
    private parseEETagAttributes(tagContent: string): string[] {
        const attributes: string[] = [];

        // Split by spaces but preserve quoted values
        const parts = this.splitPreservingQuotes(tagContent);

        for (const part of parts) {
            const trimmed = part.trim();
            if (trimmed) {
                attributes.push(trimmed);
            }
        }

        return attributes;
    }

    /**
     * Split string preserving quoted values
     * @param str String to split
     * @returns Array of parts
     */
    private splitPreservingQuotes(str: string): string[] {
        const parts: string[] = [];
        let current = '';
        let inQuotes = false;
        let quoteChar = '';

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
            } else if (!inQuotes && char === ' ') {
                if (current.trim()) {
                    parts.push(current.trim());
                    current = '';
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
     * Determine if attributes should be wrapped
     * @param tagContent The tag content
     * @returns True if attributes should be wrapped
     */
    private shouldWrapAttributes(tagContent: string): boolean {
        // Simple heuristic: wrap if tag is longer than 80 characters
        return tagContent.length > 80;
    }
}

interface EETagMatch {
    fullMatch: string;
    content: string;
    isClosing: boolean;
    isPair: boolean;
    lineSpan: number;
    startPos: number;
    endPos: number;
}

interface ClosingTagInfo {
    lineIndex: number;
    startPos: number;
    endPos: number;
    content: string;
}
