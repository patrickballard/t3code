#!/bin/bash
# exclude-layouts.sh <new folder>: small projects whose files Git tracks although an exclude file names them.
# Needs a global gitignore with: .vscode/  *.log  house/  star/*
set -euo pipefail
mkdir -p "$1"; R="$(cd "$1" && pwd)"
repo() { git -c init.defaultBranch=main init -q "$R/$1"; cd "$R/$1"; git config user.name t; git config user.email t@example.invalid; git config core.autocrlf false; }
put() { for f in "$@"; do mkdir -p "$(dirname "$f")"; echo x > "$f"; done; }
save() { git commit -qm s; cd "$R"; }
repo plain; put .vscode/settings.json docs/build.log deep/a/b/x.log house/one/two.ts star/kept.ts src/a.ts; git add -f .; put .vscode/private.json docs/untracked.log house/untracked.ts star/untracked.ts; save
repo gitignore-names-it-too; put house/kept.txt src/house/kept.txt src/a.ts; printf 'house/\n' > .gitignore; git add -f .; put house/untracked.txt; save
repo gitignore-takes-it-back; put house/kept.ts house/plain.ts a.log b.log; printf '!house/kept.ts\n!a.log\n' > .gitignore; git add -f .; put c.log; save
repo dot-ignore; put fixtures/app.log fixtures/data.json other/app.log .vscode/settings.json; printf 'fixtures/\nother/*.log\n' > .ignore; git add -f .; save
repo dot-ignore-takes-it-back; put secret.log house/x.ts; printf '!secret.log\n!house/\n' > .ignore; git add -f .; put house/untracked.ts untracked.log; save
repo odd-names; put 'sp ace.log' 'br[a]ck.log' '#hash.log' '!bang.log' 'house/a [b]/d.ts' 'app/[slug]/page.log' '[id]/[[...s]].log' 'ü/é.log' '{a,b}.log' '日本.log'; [ "${OS:-}" = Windows_NT ] || put 'we*ird.log' 'back\slash.log' 'tail.log ' 'house/*c/d?.ts'; git add -f .; put 'sp xace.log' 'bra.log' 'house/a b/d.ts' app/s/page.log i/s.log; save
repo info-exclude; put notes.md src/a.ts src/b.ts; printf '/*\n!/src/\nsrc/b.ts\n' > .git/info/exclude; git add -f .; put local.md src/c.ts; save
repo everything-excluded; put a.ts src/b.ts src/deep/c.ts .hidden/d.ts; printf '*\n' > .git/info/exclude; git add -f .; put untracked.ts src/untracked.ts; save
repo worktree-main; put .vscode/settings.json docs/build.log a.ts; git add -f .; printf 'a.ts\n' >> .git/info/exclude; save; git -C worktree-main worktree add -q ../worktree -b two
repo nothing-committed; put .vscode/settings.json a.ts; git add -f .; cd "$R"
repo empty; cd "$R"; put outside-git/a.ts outside-git/b.log
echo "$(ls "$R" | wc -l) projects"
