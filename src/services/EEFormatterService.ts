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
                    // Replace the original line(s) with formatted lines
                    const startLine = i;
                    const endLine = i + eeTagMatch.lineSpan - 1;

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

        // Format with wrapped attributes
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
