# Project maintenance

Whenever any project file changes, update `/root/cherry-studio-web.zip` using `python3 scripts/export-project.py` after completing the changes. The archive must include the sanitized project source only. Keep the explicit path list current when adding project files. Exclude production `.env`, credentials, user data, databases, backup archives, logs, dependencies, and downloaded upstream packages. Verify the generated archive before marking the change complete.
