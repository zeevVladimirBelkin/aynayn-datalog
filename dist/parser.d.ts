import { type Program, type SourceLocation } from "./ast.js";
export declare class ParseError extends Error {
    readonly location: SourceLocation;
    constructor(message: string, location: SourceLocation);
}
export declare class Parser {
    private lexer;
    private current;
    private sourceFile;
    parse(source: string, sourceFile?: string): Program;
    private parseClause;
    private parseGoal;
    private parsePredicate;
    private parseTerm;
    private parseArithmetic;
    private accept;
    private expect;
    private advance;
    private location;
}
export declare function parse(source: string, sourceFile?: string): Program;
//# sourceMappingURL=parser.d.ts.map