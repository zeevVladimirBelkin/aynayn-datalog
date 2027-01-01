% The facts file is loaded at compile time and becomes ordinary base facts.
:- consult("facts.json").

:- predicate_type(parent, [atom, atom]).
:- predicate_type(ancestor, [atom, atom]).
:- predicate_type(person, [atom]).
:- predicate_type(blocked, [atom]).

% Direct and transitive relations. The second rule is recursive.
ancestor(X, Y) :- parent(X, Y).
ancestor(X, Y) :- parent(X, Z), ancestor(Z, Y).

% Stratified negation: Erin is excluded because blocked(erin) is known.
eligible(X) :- person(X), not blocked(X).

% A finite domain is expanded to a generated indexed unary relation.
:- finite_domain(colour, [red, green, blue]).
non_red_colour(C) :- in_domain(C, colour), dif(C, red).

% Candidate/evidence relations are consumed by rankCandidates().
