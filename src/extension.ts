import * as vscode from "vscode";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const output = vscode.window.createOutputChannel("CommitSmith");
let extensionContextRef: vscode.ExtensionContext | undefined;

type Provider = "openai" | "anthropic" | "google" | "openrouter" | "groq" | "xai" | "huggingface" | "custom";
const ALL_PROVIDERS: Provider[] = ["openai", "anthropic", "google", "openrouter", "groq", "xai", "huggingface", "custom"];

interface SidebarSaveMessage {
  type: "saveSettings";
  provider: Provider;
  model: string;
  temperature: number;
  customApiBaseUrl: string;
  apiKey: string;
}

interface SidebarLoadProviderKeyMessage {
  type: "loadProviderKey";
  provider: Provider;
}

interface SidebarGenerateMessage {
  type: "generateStaged" | "generateAll";
}

type SidebarMessage = SidebarSaveMessage | SidebarLoadProviderKeyMessage | SidebarGenerateMessage;

interface GitRepository {
  rootUri: vscode.Uri;
  inputBox: { value: string };
}

interface GitApi {
  repositories: GitRepository[];
}

interface ChangedFile {
  path: string;
  status: string;
}

export function activate(context: vscode.ExtensionContext): void {
  extensionContextRef = context;
  output.appendLine("CommitSmith activated.");
  context.subscriptions.push(output);
  context.subscriptions.push(vscode.window.registerWebviewViewProvider("opensmith.sidebar", new OpenSmithSidebarProvider()));

  context.subscriptions.push(
    vscode.commands.registerCommand("commitsmith.generateCommitMessageStaged", async () => {
      output.appendLine("Command invoked: generateCommitMessageStaged");
      await generateAndFillCommitMessage(true);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("commitsmith.generateCommitMessageAll", async () => {
      output.appendLine("Command invoked: generateCommitMessageAll");
      await generateAndFillCommitMessage(false);
    })
  );
}

export function deactivate(): void {
  // no-op
}

class OpenSmithSidebarProvider implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;

  public resolveWebviewView(webviewView: vscode.WebviewView): void | Thenable<void> {
    this.view = webviewView;
    const webview = webviewView.webview;
    webview.options = { enableScripts: true };
    webview.html = this.getHtml(webview);
    webview.onDidReceiveMessage(async (message: SidebarMessage) => {
      await this.onMessage(message);
    });
    void this.pushState();
  }

  private async onMessage(message: SidebarMessage): Promise<void> {
    if (message.type === "loadProviderKey") {
      if (!isProvider(message.provider)) {
        return;
      }

      const key = await getProviderApiKey(message.provider);
      this.view?.webview.postMessage({ type: "providerKey", provider: message.provider, apiKey: key });
      return;
    }

    if (message.type === "generateStaged") {
      await vscode.commands.executeCommand("commitsmith.generateCommitMessageStaged");
      return;
    }

    if (message.type === "generateAll") {
      await vscode.commands.executeCommand("commitsmith.generateCommitMessageAll");
      return;
    }

    if (message.type !== "saveSettings" || !isProvider(message.provider)) {
      return;
    }

    const target = getPreferredConfigurationTarget();
    const config = vscode.workspace.getConfiguration("commitsmith");
    await config.update("provider", message.provider, target);
    await config.update("model", message.model.trim(), target);
    await config.update("temperature", clampTemperature(message.temperature), target);
    await config.update("customApiBaseUrl", message.customApiBaseUrl.trim(), target);
    await setProviderApiKey(message.provider, message.apiKey.trim());

    vscode.window.showInformationMessage("CommitSmith: Provider settings saved.");
    await this.pushState();
  }

  private async pushState(): Promise<void> {
    if (!this.view) {
      return;
    }

    const provider = getWorkspaceSetting<Provider>("provider", "openrouter");
    const model = getWorkspaceSetting<string>("model", "");
    const temperature = getWorkspaceSetting<number>("temperature", 0.1);
    const customApiBaseUrl = getWorkspaceSetting<string>("customApiBaseUrl", "");
    const apiKey = await getProviderApiKey(provider);

    this.view.webview.postMessage({
      type: "state",
      provider,
      model,
      temperature,
      customApiBaseUrl,
      apiKey
    });
  }

  private getHtml(webview: vscode.Webview): string {
    const nonce = getNonce();
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>OpenSmith</title>
  <style>
    html, body {
      margin: 0;
      padding: 0;
      background: var(--vscode-sideBar-background);
      color: var(--vscode-foreground);
      font-family: var(--vscode-font-family);
      font-size: 13px;
      line-height: 1.4;
    }

    * {
      box-sizing: border-box;
    }

    .page {
      padding: 14px 12px 10px;
      display: grid;
      gap: 14px;
    }

    .header {
      display: grid;
      gap: 10px;
    }

    .brand {
      width: 20px;
      height: 20px;
      border-radius: 6px;
      background: linear-gradient(140deg, var(--vscode-button-background), var(--vscode-textLink-foreground));
      box-shadow: inset 0 0 0 1px var(--vscode-focusBorder);
    }

    .title {
      font-size: 29px;
      font-weight: 600;
      margin: 0;
      line-height: 1.15;
    }

    .subtitle {
      margin: 0;
      color: var(--vscode-descriptionForeground);
      font-size: 12px;
    }

    .provider-modes {
      display: grid;
      gap: 8px;
    }

    .mode {
      display: grid;
      grid-template-columns: 16px 1fr;
      gap: 8px;
      border: 1px solid var(--vscode-panel-border, rgba(128, 128, 128, 0.35));
      border-radius: 6px;
      padding: 9px 10px;
      background: color-mix(in srgb, var(--vscode-editor-background) 86%, transparent);
      cursor: pointer;
    }

    .mode input[type="radio"] {
      margin: 2px 0 0;
      width: 13px;
      height: 13px;
      accent-color: var(--vscode-focusBorder);
      min-height: auto;
      border-radius: 50%;
      cursor: pointer;
    }

    .mode.active {
      border-color: var(--vscode-focusBorder);
      box-shadow: 0 0 0 1px var(--vscode-focusBorder);
    }

    .mode-title {
      margin: 0;
      font-size: 14px;
      font-weight: 600;
    }

    .mode-desc {
      margin: 2px 0 0;
      color: var(--vscode-descriptionForeground);
      font-size: 12px;
    }

    .mode-link {
      margin-top: 4px;
      color: var(--vscode-textLink-foreground);
      font-size: 12px;
      font-weight: 600;
      text-decoration: none;
      display: inline-block;
    }

    .settings {
      display: grid;
      gap: 10px;
      margin-top: 6px;
    }

    .field-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 12px;
      font-weight: 600;
    }

    .link {
      color: var(--vscode-textLink-foreground);
      font-weight: 500;
      text-decoration: none;
      font-size: 12px;
    }

    .field-group {
      display: grid;
      gap: 6px;
    }

    .field-label {
      color: var(--vscode-foreground);
      font-size: 12px;
      font-weight: 600;
    }

    .field-note {
      color: var(--vscode-descriptionForeground);
      font-size: 11px;
      font-weight: 400;
    }

    .helper {
      color: var(--vscode-descriptionForeground);
      font-size: 11px;
      margin-top: -2px;
    }

    .section-title {
      font-size: 14px;
      font-weight: 600;
      margin: 0;
    }

    .divider {
      height: 1px;
      background: var(--vscode-panel-border, rgba(128, 128, 128, 0.35));
    }

    input, select, button {
      width: 100%;
      min-height: 30px;
      border-radius: 3px;
      font: inherit;
    }

    input, select {
      padding: 0 8px;
      color: var(--vscode-input-foreground);
      background: var(--vscode-input-background);
      border: 1px solid var(--vscode-input-border, transparent);
      outline: none;
      appearance: none;
    }

    input::placeholder {
      color: var(--vscode-input-placeholderForeground, var(--vscode-descriptionForeground));
    }

    input:focus, select:focus {
      border-color: var(--vscode-focusBorder);
      box-shadow: 0 0 0 1px var(--vscode-focusBorder);
    }

    input:disabled, select:disabled {
      opacity: 0.7;
      cursor: not-allowed;
    }

    .row-2 {
      display: grid;
      grid-template-columns: 1fr;
      gap: 10px;
    }

    .footer {
      display: grid;
      grid-template-columns: 86px 1fr;
      display: grid;
      gap: 8px;
      margin-top: 4px;
    }

    button {
      border: 1px solid var(--vscode-button-border, transparent);
      cursor: pointer;
      padding: 0 10px;
      color: var(--vscode-button-foreground);
      background: var(--vscode-button-background);
      text-align: center;
      font-weight: 600;
    }

    button:hover {
      background: var(--vscode-button-hoverBackground);
    }

    button.secondary {
      color: var(--vscode-button-secondaryForeground);
      background: var(--vscode-button-secondaryBackground);
    }

    button.secondary:hover {
      background: var(--vscode-button-secondaryHoverBackground);
    }

    button:disabled {
      opacity: 0.6;
      cursor: not-allowed;
    }

    .error-text {
      color: var(--vscode-inputValidation-errorForeground, var(--vscode-errorForeground));
      font-size: 11px;
      min-height: 16px;
    }

    .status {
      min-height: 18px;
      font-size: 11px;
      color: var(--vscode-descriptionForeground);
    }

    .status.error {
      color: var(--vscode-errorForeground);
    }

    .status.success {
      color: var(--vscode-testing-iconPassed);
    }

    .hidden {
      display: none;
    }

    .mono {
      font-family: var(--vscode-editor-font-family, var(--vscode-font-family));
    }

    .generate {
      display: grid;
      gap: 8px;
    }

    @media (min-width: 360px) {
      .row-2 {
        grid-template-columns: 1fr 96px;
      }
    }

    @media (forced-colors: active) {
      button, input, select {
        forced-color-adjust: none;
      }
    }
  </style>
</head>
<body>
  <main class="page">
    <section class="header">
      <div class="brand" aria-hidden="true"></div>
      <h1 class="title">Choose your provider</h1>
      <p class="subtitle">OpenSmith needs an LLM provider to work. Choose one to get started, you can add more later.</p>

      <div class="provider-modes">
        <label class="mode" id="routerModeLabel" for="modeRouter">
          <input id="modeRouter" type="radio" name="providerMode" value="router" />
          <div>
            <p class="mode-title">OpenSmith Router</p>
            <p class="mode-desc">The easiest way to start with a curated mix of low-cost models.</p>
            <a class="mode-link" href="https://openrouter.ai" target="_blank" rel="noreferrer">Learn more</a>
          </div>
        </label>

        <label class="mode" id="thirdPartyModeLabel" for="modeThirdParty">
          <input id="modeThirdParty" type="radio" name="providerMode" value="thirdParty" />
          <div>
            <p class="mode-title">3rd-party Provider</p>
            <p class="mode-desc">Use your own API key and model configuration.</p>
          </div>
        </label>
      </div>

      <div class="settings" id="providerSettings">
        <div class="field-group">
          <div class="field-header">
            <span>API Provider</span>
            <a class="link" href="https://docs.anthropic.com/en/api/getting-started" target="_blank" rel="noreferrer">Provider Docs</a>
          </div>
          <select id="provider">
            <option value="openrouter">OpenRouter</option>
            <option value="anthropic">Anthropic</option>
            <option value="openai">OpenAI</option>
            <option value="google">Google</option>
            <option value="groq">Groq</option>
            <option value="xai">xAI</option>
            <option value="huggingface">Hugging Face</option>
            <option value="custom">Custom</option>
          </select>
        </div>

        <div class="field-group">
          <label class="field-label" for="apiKey">API Key</label>
          <input id="apiKey" type="password" placeholder="Enter API Key..." />
          <div class="helper">API keys are stored securely in VS Code Secret Storage.</div>
          <div id="apiKeyError" class="error-text hidden">You must provide a valid API key.</div>
        </div>

        <div class="field-group">
          <label class="field-label" for="model">Model <span class="field-note">Optional</span></label>
          <input id="model" type="text" placeholder="Leave empty for provider default" />
        </div>

        <div class="row-2">
          <div class="field-group hidden" id="customBaseGroup">
            <label class="field-label" for="customApiBaseUrl">Custom Base URL</label>
            <input id="customApiBaseUrl" type="text" placeholder="https://api.example.com/v1" />
          </div>
          <div class="field-group">
            <label class="field-label" for="temperature">Temp</label>
            <input id="temperature" class="mono" type="number" min="0" max="1" step="0.1" />
          </div>
        </div>

        <div id="tempError" class="error-text"></div>
      </div>
    </section>

    <div class="footer">
      <button class="secondary" id="backBtn" disabled>Back</button>
      <button id="saveBtn">Finish</button>
    </div>

    <div class="divider" aria-hidden="true"></div>

    <section class="generate">
      <h2 class="section-title">Generate</h2>
      <div>
        <button class="secondary" id="generateStagedBtn">Generate from staged changes</button>
      </div>
      <div>
        <button class="secondary" id="generateAllBtn">Generate from all changes</button>
      </div>
    </section>

    <div id="status" class="status" role="status" aria-live="polite"></div>
  </main>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const provider = document.getElementById("provider");
    const model = document.getElementById("model");
    const temperature = document.getElementById("temperature");
    const customApiBaseUrl = document.getElementById("customApiBaseUrl");
    const customBaseGroup = document.getElementById("customBaseGroup");
    const apiKey = document.getElementById("apiKey");
    const modeRouter = document.getElementById("modeRouter");
    const modeThirdParty = document.getElementById("modeThirdParty");
    const routerModeLabel = document.getElementById("routerModeLabel");
    const thirdPartyModeLabel = document.getElementById("thirdPartyModeLabel");
    const providerSettings = document.getElementById("providerSettings");
    const apiKeyError = document.getElementById("apiKeyError");
    const status = document.getElementById("status");
    const tempError = document.getElementById("tempError");
    let lastThirdPartyProvider = "anthropic";

    function setStatus(message, kind = "info") {
      status.textContent = message;
      status.className = "status" + (kind === "error" ? " error" : kind === "success" ? " success" : "");
    }

    function getProviderMode() {
      return modeRouter.checked ? "router" : "thirdParty";
    }

    function updateModeCards() {
      routerModeLabel.classList.toggle("active", modeRouter.checked);
      thirdPartyModeLabel.classList.toggle("active", modeThirdParty.checked);
    }

    function syncModeFromProvider() {
      if (provider.value === "openrouter") {
        modeRouter.checked = true;
      } else {
        modeThirdParty.checked = true;
      }
      updateModeCards();
    }

    function applyModeToProvider() {
      const mode = getProviderMode();
      if (mode === "router") {
        provider.value = "openrouter";
      } else if (provider.value === "openrouter") {
        provider.value = lastThirdPartyProvider;
      }
    }

    function updateProviderView() {
      const isRouterMode = getProviderMode() === "router";
      const isCustom = provider.value === "custom";
      providerSettings.classList.toggle("hidden", false);
      customBaseGroup.classList.toggle("hidden", !isCustom);
      customApiBaseUrl.disabled = !isCustom;
      apiKey.disabled = isRouterMode;
      apiKeyError.classList.add("hidden");
      if (!isCustom) {
        customApiBaseUrl.value = "";
      }
      if (isRouterMode) {
        apiKey.placeholder = "Optional for OpenRouter";
      } else {
        apiKey.placeholder = "Enter API Key...";
      }
    }

    function validateTemperature() {
      const value = Number(temperature.value || "0.1");
      if (!Number.isFinite(value) || value < 0 || value > 1) {
        tempError.textContent = "Temperature must be between 0 and 1.";
        return false;
      }

      tempError.textContent = "";
      return true;
    }

    function validateApiKey() {
      if (getProviderMode() === "router") {
        apiKeyError.classList.add("hidden");
        return true;
      }

      const valid = (apiKey.value || "").trim().length > 0;
      apiKeyError.classList.toggle("hidden", valid);
      return valid;
    }

    modeRouter.addEventListener("change", () => {
      applyModeToProvider();
      updateModeCards();
      updateProviderView();
      vscode.postMessage({ type: "loadProviderKey", provider: provider.value });
    });

    modeThirdParty.addEventListener("change", () => {
      applyModeToProvider();
      updateModeCards();
      updateProviderView();
      vscode.postMessage({ type: "loadProviderKey", provider: provider.value });
    });

    provider.addEventListener("change", () => {
      if (provider.value !== "openrouter") {
        lastThirdPartyProvider = provider.value;
      }
      syncModeFromProvider();
      updateProviderView();
      vscode.postMessage({ type: "loadProviderKey", provider: provider.value });
    });

    temperature.addEventListener("input", () => {
      validateTemperature();
    });

    apiKey.addEventListener("input", () => {
      validateApiKey();
    });

    document.getElementById("saveBtn").addEventListener("click", () => {
      if (!validateTemperature()) {
        setStatus("Fix temperature before saving.", "error");
        return;
      }

      if (!validateApiKey()) {
        setStatus("You must provide a valid API key.", "error");
        return;
      }

      vscode.postMessage({
        type: "saveSettings",
        provider: provider.value,
        model: model.value,
        temperature: Number(temperature.value || "0.1"),
        customApiBaseUrl: customApiBaseUrl.value,
        apiKey: apiKey.value
      });
      setStatus("Provider settings saved.", "success");
    });

    document.getElementById("generateStagedBtn").addEventListener("click", () => {
      vscode.postMessage({ type: "generateStaged" });
      setStatus("Generating commit message from staged changes...");
    });

    document.getElementById("generateAllBtn").addEventListener("click", () => {
      vscode.postMessage({ type: "generateAll" });
      setStatus("Generating commit message from all changes...");
    });

    window.addEventListener("message", (event) => {
      const message = event.data;
      if (message.type === "state") {
        provider.value = message.provider || "openrouter";
        model.value = message.model || "";
        temperature.value = String(message.temperature ?? 0.1);
        customApiBaseUrl.value = message.customApiBaseUrl || "";
        apiKey.value = message.apiKey || "";
        if (provider.value !== "openrouter") {
          lastThirdPartyProvider = provider.value;
        }
        syncModeFromProvider();
        updateProviderView();
        validateTemperature();
        validateApiKey();
      }

      if (message.type === "providerKey") {
        if (message.provider === provider.value) {
          apiKey.value = message.apiKey || "";
          validateApiKey();
        }
      }
    });

    syncModeFromProvider();
    updateModeCards();
    updateProviderView();
    validateTemperature();
    validateApiKey();
  </script>
</body>
</html>`;
  }
}

async function generateAndFillCommitMessage(staged: boolean): Promise<void> {
  output.appendLine(`Starting generation. staged=${String(staged)}`);
  const repo = await getRepository();
  if (!repo) {
    output.appendLine("No git repository found.");
    vscode.window.showErrorMessage(
      "CommitSmith: No git repository found in this workspace. Open a folder that contains a .git repository."
    );
    return;
  }

  const repoPath = repo.rootUri.fsPath;
  const diff = await getDiff(repoPath, staged);
  const changedFiles = await getChangedFilesWithStatus(repoPath, staged);
  const untrackedFiles = staged ? [] : await getUntrackedFiles(repoPath);
  const allFiles: ChangedFile[] = [...changedFiles, ...untrackedFiles.map((path) => ({ path, status: "??" }))];

  if ((!diff || !diff.trim()) && allFiles.length === 0) {
    const scope = staged ? "staged" : "working";
    output.appendLine(`No ${scope} changes found.`);
    vscode.window.showInformationMessage(`CommitSmith: No ${scope} changes found.`);
    return;
  }

  const config = vscode.workspace.getConfiguration("commitsmith");
  const maxDiffChars = config.get<number>("maxDiffChars", 12000);
  const truncatedDiff = diff.slice(0, maxDiffChars);
  const preferredType = inferPreferredCommitType(allFiles.map((file) => file.path));
  const fileContext = await buildFileContext(repoPath, staged, allFiles, maxDiffChars);

  const modelMessage = await generateMessageFromProvider(truncatedDiff, allFiles, fileContext, preferredType);
  if (!modelMessage) {
    output.appendLine("Skipping commit input update due to provider/config failure.");
    return;
  }

  const commitMessage = normalizeConventionalCommit(modelMessage, preferredType);
  output.appendLine(`Generated message: ${commitMessage}`);

  repo.inputBox.value = commitMessage;
  vscode.window.showInformationMessage("CommitSmith: Commit message added to Source Control input.");
}

async function getRepository(): Promise<GitRepository | undefined> {
  const gitExtension = vscode.extensions.getExtension("vscode.git");
  if (!gitExtension) {
    output.appendLine("VS Code Git extension not found.");
    return undefined;
  }

  if (!gitExtension.isActive) {
    await gitExtension.activate();
  }

  const gitExports = gitExtension.exports as { getAPI?: (version: number) => GitApi } | undefined;
  const api = gitExports?.getAPI?.(1);
  if (!api) {
    output.appendLine("Git extension API unavailable.");
    return undefined;
  }

  for (let attempt = 0; attempt < 6; attempt += 1) {
    if (api.repositories.length > 0) {
      return api.repositories[0];
    }

    if (attempt === 0) {
      await tryOpenWorkspaceRepositories();
    }

    await sleep(350);
  }

  const openedNearestRepo = await tryOpenNearestGitRepository(api);
  if (openedNearestRepo) {
    return openedNearestRepo;
  }

  output.appendLine("Git extension API has empty repository list after retries.");
  return undefined;
}

async function tryOpenWorkspaceRepositories(): Promise<void> {
  const folders = vscode.workspace.workspaceFolders || [];
  for (const folder of folders) {
    if (!(await isGitRepo(folder.uri.fsPath))) {
      continue;
    }

    try {
      await vscode.commands.executeCommand("git.openRepository", folder.uri);
      output.appendLine(`Requested git.openRepository for ${folder.uri.fsPath}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      output.appendLine(`git.openRepository failed for ${folder.uri.fsPath}: ${message}`);
    }
  }
}

async function isGitRepo(path: string): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync("git", ["-C", path, "rev-parse", "--is-inside-work-tree"]);
    return stdout.trim() === "true";
  } catch {
    return false;
  }
}

async function tryOpenNearestGitRepository(api: GitApi): Promise<GitRepository | undefined> {
  const candidatePaths = new Set<string>();
  const activeEditorUri = vscode.window.activeTextEditor?.document.uri;
  if (activeEditorUri?.scheme === "file") {
    candidatePaths.add(dirname(activeEditorUri.fsPath));
  }

  for (const folder of vscode.workspace.workspaceFolders || []) {
    candidatePaths.add(folder.uri.fsPath);
  }

  for (const candidatePath of candidatePaths) {
    const gitRoot = await getGitRoot(candidatePath);
    if (!gitRoot) {
      continue;
    }

    try {
      await vscode.commands.executeCommand("git.openRepository", vscode.Uri.file(gitRoot));
      output.appendLine(`Requested git.openRepository for detected git root ${gitRoot}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      output.appendLine(`git.openRepository failed for ${gitRoot}: ${message}`);
      continue;
    }

    await sleep(350);
    const matchedRepo = api.repositories.find((repo) => normalizeFsPath(repo.rootUri.fsPath) === normalizeFsPath(gitRoot));
    if (matchedRepo) {
      return matchedRepo;
    }
  }

  return api.repositories[0];
}

async function getGitRoot(path: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync("git", ["-C", path, "rev-parse", "--show-toplevel"]);
    const root = stdout.trim();
    return root || undefined;
  } catch {
    return undefined;
  }
}

function normalizeFsPath(pathValue: string): string {
  return pathValue.replace(/\\/g, "/").toLowerCase();
}

function isProvider(value: string): value is Provider {
  return (ALL_PROVIDERS as string[]).includes(value);
}

function getPreferredConfigurationTarget(): vscode.ConfigurationTarget {
  return vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0
    ? vscode.ConfigurationTarget.Workspace
    : vscode.ConfigurationTarget.Global;
}

function clampTemperature(value: number): number {
  if (!Number.isFinite(value)) {
    return 0.1;
  }

  return Math.min(1, Math.max(0, value));
}

function getNonce(): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let value = "";
  for (let i = 0; i < 24; i += 1) {
    value += chars.charAt(Math.floor(Math.random() * chars.length));
  }

  return value;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function getDiff(repoPath: string, staged: boolean): Promise<string> {
  const args = staged ? ["-C", repoPath, "diff", "--cached", "--no-color"] : ["-C", repoPath, "diff", "--no-color"];

  try {
    const { stdout } = await execFileAsync("git", args, { maxBuffer: 8 * 1024 * 1024 });
    output.appendLine(`Git diff read OK. chars=${stdout.length}`);
    return stdout;
  } catch {
    output.appendLine("Failed to read git diff.");
    return "";
  }
}

async function getChangedFilesWithStatus(repoPath: string, staged: boolean): Promise<ChangedFile[]> {
  const args = staged ? ["-C", repoPath, "diff", "--cached", "--name-status"] : ["-C", repoPath, "diff", "--name-status"];
  try {
    const { stdout } = await execFileAsync("git", args, { maxBuffer: 2 * 1024 * 1024 });
    return stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .map((line) => parseNameStatusLine(line))
      .filter((file): file is ChangedFile => Boolean(file));
  } catch {
    return [];
  }
}

function parseNameStatusLine(line: string): ChangedFile | undefined {
  const parts = line.split("\t").map((part) => part.trim()).filter((part) => part.length > 0);
  if (parts.length < 2) {
    return undefined;
  }

  const status = parts[0];
  const path = parts[parts.length - 1];
  return { status, path };
}

async function getUntrackedFiles(repoPath: string): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync("git", ["-C", repoPath, "ls-files", "--others", "--exclude-standard"], {
      maxBuffer: 2 * 1024 * 1024
    });
    return stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  } catch {
    return [];
  }
}

async function buildFileContext(
  repoPath: string,
  staged: boolean,
  files: ChangedFile[],
  maxChars: number
): Promise<string> {
  if (files.length === 0) {
    return "";
  }

  const fileList = files.map((file) => `- [${file.status}] ${file.path}`).join("\n");
  const lines: string[] = [`Files and status:\n${fileList}`];
  const fileContextBudget = Math.max(2000, Math.floor(maxChars * 0.6));
  let used = 0;

  for (const file of files) {
    const shouldIncludeFullContent = file.status.startsWith("A") || file.status === "??";
    if (!shouldIncludeFullContent || used >= fileContextBudget) {
      continue;
    }

    const content = await getFileContentForContext(repoPath, staged, file);
    if (!content) {
      continue;
    }

    const perFileLimit = 2500;
    const remaining = fileContextBudget - used;
    const allowed = Math.max(0, Math.min(perFileLimit, remaining));
    if (allowed === 0) {
      break;
    }

    const snippet = content.slice(0, allowed);
    const truncated = content.length > allowed ? "\n...[truncated]..." : "";
    lines.push(`File content (${file.path}):\n${snippet}${truncated}`);
    used += snippet.length;
  }

  return lines.join("\n\n");
}

async function getFileContentForContext(repoPath: string, staged: boolean, file: ChangedFile): Promise<string> {
  try {
    if (file.status.startsWith("A") && staged) {
      const { stdout } = await execFileAsync("git", ["-C", repoPath, "show", `:${file.path}`], { maxBuffer: 4 * 1024 * 1024 });
      return stdout;
    }

    if (file.status === "??") {
      const fsPath = vscode.Uri.joinPath(vscode.Uri.file(repoPath), file.path).fsPath;
      return await readFile(fsPath, "utf8");
    }

    return "";
  } catch {
    return "";
  }
}

function inferPreferredCommitType(files: string[]): string | undefined {
  if (files.length === 0) {
    return undefined;
  }

  const isDocFile = (path: string): boolean => {
    const lower = path.toLowerCase();
    return (
      lower.endsWith(".md") ||
      lower.endsWith(".mdx") ||
      lower.startsWith("docs/") ||
      lower.startsWith("doc/") ||
      lower.includes("/docs/")
    );
  };

  return files.every(isDocFile) ? "docs" : undefined;
}

function getSystemPrompt(): string {
  return [
    "You are a git commit assistant.",
    "Write a Conventional Commit message based on the diff.",
    "Rules:",
    "- First line must use format: type(scope): summary OR type: summary",
    "- Keep summary <= 72 characters",
    "- Use imperative mood",
    "- You may include a short body after a blank line when useful",
    "- If body is present, prefer 2-4 concise bullet points prefixed with '- '",
    "- Keep each bullet focused on one concrete change",
    "- No markdown headings, no quotes, no code fences"
  ].join("\n");
}

function getDefaultModel(provider: Provider): string {
  switch (provider) {
    case "openai":
      return "gpt-4o-mini";
    case "anthropic":
      return "claude-3-5-haiku-latest";
    case "google":
      return "gemini-1.5-flash";
    case "groq":
      return "llama-3.1-8b-instant";
    case "xai":
      return "grok-2-latest";
    case "huggingface":
      return "Qwen/Qwen2.5-Coder-32B-Instruct";
    case "custom":
      return "";
    case "openrouter":
    default:
      return "openai/gpt-4o-mini";
  }
}

async function getProviderApiKey(provider: Provider): Promise<string> {
  const secretKey = getSecretStorageKey(provider);
  const storedSecret = await extensionContextRef?.secrets.get(secretKey);
  if (storedSecret?.trim()) {
    return storedSecret.trim();
  }

  const legacySettingKey = getLegacyApiKeySettingName(provider);
  if (!legacySettingKey) {
    return "";
  }

  return getWorkspaceSetting<string>(legacySettingKey, "").trim();
}

async function setProviderApiKey(provider: Provider, apiKey: string): Promise<void> {
  const secretKey = getSecretStorageKey(provider);
  if (!extensionContextRef) {
    return;
  }

  if (!apiKey) {
    await extensionContextRef.secrets.delete(secretKey);
    return;
  }

  await extensionContextRef.secrets.store(secretKey, apiKey);
}

function getSecretStorageKey(provider: Provider): string {
  return `commitsmith.apiKey.${provider}`;
}

function getLegacyApiKeySettingName(provider: Provider): string | undefined {
  switch (provider) {
    case "openai":
      return "openaiApiKey";
    case "anthropic":
      return "anthropicApiKey";
    case "google":
      return "googleApiKey";
    case "groq":
      return "groqApiKey";
    case "xai":
      return "xaiApiKey";
    case "huggingface":
      return "huggingFaceApiKey";
    case "custom":
      return "customApiKey";
    case "openrouter":
    default:
      return "openRouterApiKey";
  }
}

function getOpenAiCompatibleBaseUrl(config: vscode.WorkspaceConfiguration, provider: Provider): string {
  switch (provider) {
    case "openai":
      return "https://api.openai.com/v1";
    case "openrouter":
      return "https://openrouter.ai/api/v1";
    case "groq":
      return "https://api.groq.com/openai/v1";
    case "xai":
      return "https://api.x.ai/v1";
    case "huggingface":
      return "https://router.huggingface.co/v1";
    case "custom": {
      const customUrl = config.get<string>("customApiBaseUrl", "").trim();
      return customUrl;
    }
    default:
      return "";
  }
}

async function generateMessageFromProvider(
  diff: string,
  changedFiles: ChangedFile[],
  fileContext: string,
  preferredType?: string
): Promise<string | undefined> {
  const config = vscode.workspace.getConfiguration("commitsmith");
  const configuredProvider = getWorkspaceSetting<Provider>("provider", "openrouter");
  const configuredModel = getWorkspaceSetting<string>("model", "").trim();
  const temperature = getWorkspaceSetting<number>("temperature", 0.1);

  let provider = configuredProvider;
  let apiKey = await getProviderApiKey(provider);
  if (!apiKey) {
    const fallback = await findFirstConfiguredProvider();
    if (!fallback) {
      output.appendLine(`Missing API key for provider: ${provider}`);
      vscode.window.showErrorMessage(`CommitSmith: Set API key for provider '${provider}' in settings.`);
      return undefined;
    }

    provider = fallback.provider;
    apiKey = fallback.apiKey;
    output.appendLine(`Provider '${configuredProvider}' missing key. Falling back to '${provider}'.`);
  }

  const model = configuredModel || getDefaultModel(provider);
  output.appendLine(`Using provider=${provider}, model=${model || "(empty)"}`);

  const systemPrompt = getSystemPrompt();
  const filesSection =
    changedFiles.length > 0 ? `Changed files:\n${changedFiles.map((f) => `- [${f.status}] ${f.path}`).join("\n")}\n\n` : "";
  const typeHint = preferredType ? `Type hint: prefer '${preferredType}' for this change.\n\n` : "";
  const contextSection = fileContext ? `Additional file context:\n${fileContext}\n\n` : "";
  const userPrompt = `${typeHint}${filesSection}${contextSection}Diff:\n${diff}`;

  try {
    switch (provider) {
      case "anthropic":
        return await callAnthropic(apiKey, model, temperature, systemPrompt, userPrompt);
      case "google":
        return await callGoogle(apiKey, model, temperature, systemPrompt, userPrompt);
      case "openai":
      case "openrouter":
      case "groq":
      case "xai":
      case "huggingface":
      case "custom":
      default: {
        const baseUrl = getOpenAiCompatibleBaseUrl(config, provider);
        if (!baseUrl) {
          vscode.window.showErrorMessage("CommitSmith: Set commitsmith.customApiBaseUrl for provider 'custom'.");
          return undefined;
        }

        return await callOpenAiCompatible(provider, baseUrl, apiKey, model, temperature, systemPrompt, userPrompt);
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    output.appendLine(`Provider call failed: ${message}`);
    vscode.window.showErrorMessage(`CommitSmith: Provider call failed (${message}).`);
    return undefined;
  }
}

async function findFirstConfiguredProvider(): Promise<{ provider: Provider; apiKey: string } | undefined> {
  for (const provider of ALL_PROVIDERS) {
    const apiKey = await getProviderApiKey(provider);
    if (apiKey) {
      return { provider, apiKey };
    }
  }

  return undefined;
}

function getWorkspaceSetting<T>(key: string, defaultValue: T): T {
  const config = vscode.workspace.getConfiguration("commitsmith");
  const inspected = config.inspect<T>(key);

  if (inspected?.workspaceFolderLanguageValue !== undefined) {
    return inspected.workspaceFolderLanguageValue;
  }

  if (inspected?.workspaceFolderValue !== undefined) {
    return inspected.workspaceFolderValue;
  }

  if (inspected?.workspaceLanguageValue !== undefined) {
    return inspected.workspaceLanguageValue;
  }

  if (inspected?.workspaceValue !== undefined) {
    return inspected.workspaceValue;
  }

  if (inspected?.globalLanguageValue !== undefined) {
    return inspected.globalLanguageValue;
  }

  if (inspected?.globalValue !== undefined) {
    return inspected.globalValue;
  }

  if (inspected?.defaultValue !== undefined) {
    return inspected.defaultValue;
  }

  return defaultValue;
}

async function callOpenAiCompatible(
  provider: Provider,
  baseUrl: string,
  apiKey: string,
  model: string,
  temperature: number,
  systemPrompt: string,
  userPrompt: string
): Promise<string> {
  const normalizedBase = baseUrl.replace(/\/+$/, "");
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${apiKey}`
  };

  if (provider === "openrouter") {
    headers["HTTP-Referer"] = "https://github.com/commitsmith";
    headers["X-Title"] = "CommitSmith";
  }

  const response = await fetch(`${normalizedBase}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model,
      temperature,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt }
      ]
    })
  });

  if (!response.ok) {
    throw new Error(await toHttpError(response));
  }

  const data = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = (data.choices?.[0]?.message?.content || "").trim();
  if (!content) {
    throw new Error("Empty response from model. Try a different model or provider.");
  }

  return content;
}

async function callAnthropic(
  apiKey: string,
  model: string,
  temperature: number,
  systemPrompt: string,
  userPrompt: string
): Promise<string> {
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01"
    },
    body: JSON.stringify({
      model,
      max_tokens: 120,
      temperature,
      system: systemPrompt,
      messages: [{ role: "user", content: userPrompt }]
    })
  });

  if (!response.ok) {
    throw new Error(await toHttpError(response));
  }

  const data = (await response.json()) as {
    content?: Array<{ type?: string; text?: string }>;
  };

  const textBlocks = (data.content || []).filter((part) => part.type === "text").map((part) => part.text || "");
  const content = textBlocks.join("\n").trim();
  if (!content) {
    throw new Error("Empty response from model. Try a different model or provider.");
  }

  return content;
}

async function callGoogle(
  apiKey: string,
  model: string,
  temperature: number,
  systemPrompt: string,
  userPrompt: string
): Promise<string> {
  const urlModel = encodeURIComponent(model);
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${urlModel}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      contents: [
        {
          role: "user",
          parts: [{ text: `${systemPrompt}\n\n${userPrompt}` }]
        }
      ],
      generationConfig: {
        temperature,
        maxOutputTokens: 120
      }
    })
  });

  if (!response.ok) {
    throw new Error(await toHttpError(response));
  }

  const data = (await response.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };

  const first = data.candidates?.[0]?.content?.parts?.map((part) => part.text || "").join("\n") || "";
  const content = first.trim();
  if (!content) {
    throw new Error("Empty response from model. Try a different model or provider.");
  }

  return content;
}

async function toHttpError(response: Response): Promise<string> {
  const body = await response.text();
  const compact = body.replace(/\s+/g, " ").trim();
  const shortBody = compact.slice(0, 220);
  return `HTTP ${response.status}${shortBody ? `: ${shortBody}` : ""}`;
}

function normalizeConventionalCommit(text: string, preferredType?: string): string {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  const lines = normalized.split("\n");
  const headerRaw = (lines[0] || "").trim();
  const header = headerRaw.replace(/^['"`]+|['"`]+$/g, "");
  const body = lines.slice(1).join("\n").trim();

  const conventionalPattern = /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([a-z0-9._/-]+\))?:\s.+$/i;
  if (conventionalPattern.test(header)) {
    const normalizedBody = normalizeCommitBody(body);
    return normalizedBody ? `${header}\n\n${normalizedBody}` : header;
  }

  const fallbackType = preferredType || "chore";
  if (header.length > 0) {
    const normalizedBody = normalizeCommitBody(body);
    return normalizedBody
      ? `${fallbackType}: ${header.slice(0, 64)}\n\n${normalizedBody}`
      : `${fallbackType}: ${header.slice(0, 64)}`;
  }

  return `${fallbackType}: update code changes`;
}

function normalizeCommitBody(body: string): string {
  const trimmed = body.trim();
  if (!trimmed) {
    return "";
  }

  const lines = trimmed
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const bulletLines = lines.filter((line) => line.startsWith("- "));
  if (bulletLines.length > 0) {
    return bulletLines.slice(0, 4).join("\n");
  }

  const sentenceParts = trimmed
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .slice(0, 4);

  return sentenceParts.map((part) => `- ${part.replace(/[.!?]+$/, "")}`).join("\n");
}
