# Needs design

A rough idea from the user, kept as an issue until they want to work on it.

```mermaid
flowchart TD
  note([user asks to file a rough note]) --> issue["open an issue<br/>label needs-design"]:::main
  issue --> rest([rests])
  rest -->|user says go| read["read<br/>code, related issues, prior art"]:::sub
  read --> options["options<br/>2 or 3, drawn or prototyped"]:::sub
  options --> pick["user picks"]:::user
  pick -->|not yet| rest
  pick -->|other ideas| options
  pick -->|picked| spec["write the choice into the issue<br/>with done when"]:::main
  spec --> build["feature or bug-fix playbook<br/>PR gets ready-for-human"]:::main
  build --> merge["user checks and merges"]:::user
  merge -->|wants changes| build
  merge -->|merged| close["close out<br/>@issue-lifecycle"]:::main
  classDef main fill:#86efac,stroke:#16a34a,color:#052e16
  classDef sub fill:#fca5a5,stroke:#dc2626,color:#450a0a
  classDef user fill:#fde68a,stroke:#d97706,color:#451a03
```

- **open an issue**: only when the user asks for one; an idea in chat is not a
  request. @issue-create, with the note in the user's own words. Fix what makes
  it unreadable, add no ideas of your own. On a public repo, show the user the
  text and wait for a yes. Create `needs-design` or `ready-for-human`
  with `gh label create` when the repo lacks it.
- **rests**: the label means nobody starts. Only the user's word moves it, in
  chat or on the issue.
- **options**: ask about what the user would notice. Settle the rest yourself.
  Recommend one.
- **write the choice**: end it with "The PR gets `ready-for-human`", so another
  session sees the hold too. Then remove `needs-design`.
- **build**: run @ship with `stop=pr` and put `ready-for-human` on the PR when you
  open it. Follow `playbooks/review-pr.md` up to the approval, then leave the merge
  to the user.
