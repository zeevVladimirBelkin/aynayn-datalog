import { freezeTerm } from "./ast.js";
export class ParseError extends Error {
    location;
    constructor(message, location) {
        super(`${message} at ${location.line}:${location.column}`);
        this.location = location;
        this.name = "ParseError";
    }
}
class Lexer {
    source;
    offset = 0;
    line = 1;
    column = 1;
    constructor(source) {
        this.source = source;
    }
    next() {
        this.skipTrivia();
        const start = { offset: this.offset, line: this.line, column: this.column };
        if (this.offset >= this.source.length)
            return { kind: "eof", value: "", ...start };
        const c = this.peek();
        if (/[A-Z_]/.test(c))
            return this.readWord("variable", start);
        if (/[a-z]/.test(c))
            return this.readWord("atom", start);
        if (/[0-9]/.test(c))
            return this.readNumber(start);
        if (c === "'" || c === '"')
            return this.readString(c, start);
        for (const symbol of [":-", "\\+", "\\=", "=<", ">="])
            if (this.source.startsWith(symbol, this.offset))
                return this.readSymbol(symbol, start);
        if ("()[]{},.|+-*/<>=:".includes(c))
            return this.readSymbol(c, start);
        throw new ParseError(`Unexpected character ${JSON.stringify(c)}`, start);
    }
    skipTrivia() {
        while (this.offset < this.source.length) {
            const c = this.peek();
            if (/\s/.test(c)) {
                this.advance();
                continue;
            }
            if (c === "%") {
                while (this.offset < this.source.length && this.peek() !== "\n")
                    this.advance();
                continue;
            }
            if (this.source.startsWith("/*", this.offset)) {
                const start = { offset: this.offset, line: this.line, column: this.column };
                this.advance();
                this.advance();
                while (this.offset < this.source.length && !this.source.startsWith("*/", this.offset))
                    this.advance();
                if (this.offset >= this.source.length)
                    throw new ParseError("Unterminated block comment", start);
                this.advance();
                this.advance();
                continue;
            }
            break;
        }
    }
    readWord(kind, start) { let value = ""; while (this.peek() && /[A-Za-z0-9_]/.test(this.peek()))
        value += this.advance(); return { kind, value, ...start }; }
    readNumber(start) {
        let value = "";
        while (this.peek() && /[0-9]/.test(this.peek()))
            value += this.advance();
        if (this.peek() === "." && /[0-9]/.test(this.source[this.offset + 1] ?? "")) {
            value += this.advance();
            while (this.peek() && /[0-9]/.test(this.peek()))
                value += this.advance();
        }
        return { kind: "number", value, ...start };
    }
    readString(quote, start) {
        this.advance();
        let value = "";
        while (this.offset < this.source.length && this.peek() !== quote) {
            const c = this.advance();
            if (c === "\\") {
                const e = this.advance();
                value += { n: "\n", r: "\r", t: "\t" }[e] ?? e;
            }
            else
                value += c;
        }
        if (this.peek() !== quote)
            throw new ParseError("Unterminated string", start);
        this.advance();
        return { kind: "string", value, ...start };
    }
    readSymbol(value, start) { for (let i = 0; i < value.length; i++)
        this.advance(); return { kind: "symbol", value, ...start }; }
    peek() { return this.source[this.offset]; }
    advance() { const c = this.source[this.offset++]; if (c === "\n") {
        this.line++;
        this.column = 1;
    }
    else
        this.column++; return c; }
}
export class Parser {
    lexer;
    current;
    sourceFile;
    parse(source, sourceFile) {
        this.sourceFile = sourceFile;
        this.lexer = new Lexer(source);
        this.current = this.lexer.next();
        const clauses = [];
        const directives = [];
        const directiveSources = [];
        while (this.current.kind !== "eof") {
            if (this.accept(":-")) {
                directiveSources.push(this.location());
                directives.push(this.parsePredicate());
                this.expect(".");
            }
            else
                clauses.push(this.parseClause());
        }
        return { clauses, directives, directiveSources };
    }
    parseClause() {
        const source = this.location();
        const head = this.parsePredicate();
        const body = [];
        if (this.accept(":-")) {
            do {
                body.push(this.parseGoal());
            } while (this.accept(","));
        }
        this.expect(".");
        return { head, body, source };
    }
    parseGoal() {
        if (this.accept("not") || this.accept("\\+"))
            return { kind: "not", goal: this.parseGoal() };
        const left = this.parseTerm();
        if (this.accept("="))
            return { kind: "unify", left, right: this.parseTerm() };
        for (const op of ["\\=", "<", "=<", ">", ">="])
            if (this.accept(op))
                return { kind: "compare", operator: op, left, right: this.parseTerm() };
        if (this.accept("is"))
            return { kind: "is", target: left, expression: this.parseArithmetic() };
        if (left.kind === "atom" || left.kind === "compound")
            return { kind: "call", predicate: left.kind === "atom" ? { name: left.value, args: [] } : { name: left.functor, args: left.args } };
        throw new ParseError("Expected a predicate or goal operator", this.location());
    }
    parsePredicate() { const t = this.parseTerm(); if (t.kind === "atom")
        return { name: t.value, args: [] }; if (t.kind === "compound")
        return { name: t.functor, args: t.args }; throw new ParseError("Clause head must be a predicate", this.location()); }
    parseTerm() {
        if (this.accept("-")) {
            const number = this.current;
            if (number.kind !== "number")
                throw new ParseError("Expected numeric literal after -", this.location());
            this.advance();
            return { kind: "number", value: -Number(number.value) };
        }
        const t = this.current;
        if (t.kind === "variable") {
            this.advance();
            return { kind: "variable", name: t.value };
        }
        if (t.kind === "number") {
            this.advance();
            return { kind: "number", value: Number(t.value) };
        }
        if (t.kind === "string") {
            this.advance();
            return { kind: "string", value: t.value };
        }
        if (t.kind === "atom") {
            this.advance();
            if (!this.accept("("))
                return { kind: "atom", value: t.value };
            const args = [];
            if (!this.accept(")")) {
                do {
                    args.push(this.parseTerm());
                } while (this.accept(","));
                this.expect(")");
            }
            return { kind: "compound", functor: t.value, args };
        }
        if (this.accept("[")) {
            const items = [];
            if (!this.accept("]")) {
                do {
                    items.push(this.parseTerm());
                } while (this.accept(","));
                this.expect("]");
            }
            return { kind: "list", items };
        }
        if (this.accept("{")) {
            const fields = [], names = new Set();
            if (!this.accept("}")) {
                do {
                    const field = this.current;
                    if (field.kind !== "atom" && field.kind !== "string")
                        throw new ParseError("Record field name must be an atom or string", this.location());
                    this.advance();
                    this.expect(":");
                    if (names.has(field.value))
                        throw new ParseError("Duplicate record field " + field.value, { offset: field.offset, line: field.line, column: field.column, ...(this.sourceFile ? { file: this.sourceFile } : {}) });
                    names.add(field.value);
                    fields.push({ kind: "compound", functor: "$field", args: [{ kind: "atom", value: field.value }, this.parseTerm()] });
                } while (this.accept(","));
                this.expect("}");
            }
            return { kind: "compound", functor: "$record", args: fields };
        }
        if (this.accept("(")) {
            const term = this.parseTerm();
            this.expect(")");
            return term;
        }
        throw new ParseError("Expected term", this.location());
    }
    parseArithmetic(min = 0) {
        let left;
        if (this.accept("-"))
            left = { kind: "unary", operator: "-", operand: this.parseArithmetic(30) };
        else if (this.accept("+"))
            left = { kind: "unary", operator: "+", operand: this.parseArithmetic(30) };
        else {
            const t = this.current;
            if (t.kind === "number") {
                this.advance();
                left = { kind: "number", value: Number(t.value) };
            }
            else if (t.kind === "variable") {
                this.advance();
                left = { kind: "variable", name: t.value };
            }
            else if (t.kind === "atom") {
                this.advance();
                // A bare atom in arithmetic position is a zero-argument symbol. The
                // compiler resolves declared const/2 names to numeric literals.
                const args = [];
                if (this.accept("(")) {
                    if (!this.accept(")")) {
                        do {
                            args.push(this.parseTerm());
                        } while (this.accept(","));
                        this.expect(")");
                    }
                }
                left = { kind: "call", name: t.value, args };
            }
            else if (this.accept("(")) {
                left = this.parseArithmetic();
                this.expect(")");
            }
            else
                throw new ParseError("Expected arithmetic expression", this.location());
        }
        const prec = { "+": 10, "-": 10, "*": 20, "/": 20 };
        while ((prec[this.current.value] ?? -1) >= min) {
            const op = this.current.value;
            const p = prec[op];
            this.advance();
            left = { kind: "binary", operator: op, left, right: this.parseArithmetic(p + 1) };
        }
        return left;
    }
    accept(value) { if (this.current.value !== value)
        return false; this.advance(); return true; }
    expect(value) { if (!this.accept(value))
        throw new ParseError(`Expected ${value}, got ${this.current.value || "end of input"}`, this.location()); }
    advance() { this.current = this.lexer.next(); }
    location() { return { offset: this.current.offset, line: this.current.line, column: this.current.column, ...(this.sourceFile ? { file: this.sourceFile } : {}) }; }
}
function freezeExpression(expression) {
    if (expression.kind === "call") {
        expression.args.forEach(freezeTerm);
        Object.freeze(expression.args);
    }
    else if (expression.kind === "binary") {
        freezeExpression(expression.left);
        freezeExpression(expression.right);
    }
    else if (expression.kind === "unary")
        freezeExpression(expression.operand);
    Object.freeze(expression);
}
function freezeGoal(goal) {
    if (goal.kind === "call") {
        goal.predicate.args.forEach(freezeTerm);
        Object.freeze(goal.predicate.args);
        Object.freeze(goal.predicate);
    }
    else if (goal.kind === "not")
        freezeGoal(goal.goal);
    else if (goal.kind === "unify" || goal.kind === "compare") {
        freezeTerm(goal.left);
        freezeTerm(goal.right);
    }
    else {
        freezeTerm(goal.target);
        freezeExpression(goal.expression);
    }
    Object.freeze(goal);
}
export function parse(source, sourceFile) {
    const program = new Parser().parse(source, sourceFile);
    for (const clause of program.clauses) {
        clause.head.args.forEach(freezeTerm);
        Object.freeze(clause.head.args);
        Object.freeze(clause.head);
        clause.body.forEach(freezeGoal);
        Object.freeze(clause.body);
        Object.freeze(clause);
    }
    for (const directive of program.directives) {
        directive.args.forEach(freezeTerm);
        Object.freeze(directive.args);
        Object.freeze(directive);
    }
    Object.freeze(program.clauses);
    Object.freeze(program.directives);
    if (program.directiveSources)
        Object.freeze(program.directiveSources);
    return Object.freeze(program);
}
//# sourceMappingURL=parser.js.map