# CommitSmith

CommitSmith is a VS Code extension that generates a Conventional Commit message from git diffs using hosted LLM APIs and writes it directly into the Source Control commit input box.

## Sidebar

Use the **OpenSmith** Activity Bar view to:

- Select provider
- Set model and temperature
- Enter provider API key
- Trigger generation for staged or all changes

API keys entered in the sidebar are stored in VS Code Secret Storage.

## Commands

- `CommitSmith: Generate Commit Message (Staged)`
- `CommitSmith: Generate Commit Message (All Changes)`

## Requirements

- Git available in PATH
- API key for at least one provider

## Extension Settings

- `commitsmith.provider`
- `commitsmith.model`
- `commitsmith.temperature`
- `commitsmith.maxDiffChars`
- `commitsmith.openaiApiKey`
- `commitsmith.anthropicApiKey`
- `commitsmith.googleApiKey`
- `commitsmith.openRouterApiKey`
- `commitsmith.groqApiKey`
- `commitsmith.xaiApiKey`
- `commitsmith.huggingFaceApiKey`
- `commitsmith.customApiKey`
- `commitsmith.customApiBaseUrl`

## Supported Providers

- OpenAI
- Anthropic
- Google (Gemini)
- OpenRouter
- Groq
- xAI
- Hugging Face (OpenAI-compatible router)
- Custom OpenAI-compatible endpoint
