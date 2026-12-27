# Working in this repository

- Check your work: `npm test`, then `npm run validate`.
- A wrong "passed" is the worst bug this project can have. Fix it before anything else, and add the sample that reproduces it.
- Never relax an existing check to make a change pass. Say why it is wrong and let the owner decide.
- Do not pin a model or tell Claude how to work step by step. Add an instruction only when an eval shows it helps, and remove it when it stops helping.
- Plugin names may not contain `claude` or `anthropic`.
- Releasing, posting outside this repository, and changing the name or license need the owner's approval.
- A pull request can rewrite the workflow that judges it. The owner reviews every change to `.github/` and `quality.json` before it is merged.
- This repository is public. Keep personal paths, unreleased work and links to private sessions or projects out of files, commit messages, pull requests and comments. Say that Claude made a change with the `Co-Authored-By` line, without a session link or a "Requested by" line.
