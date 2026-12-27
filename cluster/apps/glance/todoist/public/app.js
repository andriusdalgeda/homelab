"use strict";

const apiPath = "/todoist/api/tasks";
const byId = (id) => document.getElementById(id);
const createForm = byId("create-form");
const editForm = byId("edit-form");
const deleteForm = byId("delete-form");
const editDialog = byId("edit-dialog");
const deleteDialog = byId("delete-dialog");
const taskList = byId("tasks");
let tasks = [];
let editingTask = null;
let deletingTask = null;
let busy = false;
let loading = false;
let requiresRefresh = false;

function setMessage(id, message) {
  const element = byId(id);
  element.textContent = message;
  element.hidden = !message;
}

function clearErrors() {
  for (const id of ["error", "edit-error", "delete-error"]) setMessage(id, "");
}

function setBusy(value) {
  busy = value;
  document.querySelectorAll("button, input, textarea").forEach((element) => {
    const actionControl = element.tagName === "BUTTON" || element.type === "checkbox";
    element.disabled = value || ((loading || requiresRefresh) && actionControl);
  });
  byId("refresh").disabled = value || loading;
}

async function request(url, method = "GET", body) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25000);
  try {
    const response = await fetch(url, {
      method,
      cache: "no-store",
      credentials: "same-origin",
      signal: controller.signal,
      headers: method === "GET" ? {} : {
        "Content-Type": "application/json",
        "X-Glance-Request": "1",
      },
      ...(method === "GET" ? {} : { body: JSON.stringify(body ?? {}) }),
    });
    if (response.status === 204) return null;
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      const error = new Error(typeof data?.error === "string" ? data.error : `The request failed (${response.status}).`);
      error.requiresRefresh = method !== "GET" && response.status >= 500;
      throw error;
    }
    if (data === null) {
      const error = new Error("The server returned an unexpected response. Refresh before retrying.");
      error.requiresRefresh = method !== "GET";
      throw error;
    }
    return data;
  } catch (error) {
    if (error.name === "AbortError" || error instanceof TypeError) {
      const failure = new Error(method === "GET"
        ? "Could not load tasks. Check your connection and refresh."
        : "Could not confirm the change. Refresh before retrying; it may already have been saved.");
      failure.requiresRefresh = method !== "GET";
      throw failure;
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function button(text, action, className) {
  const element = document.createElement("button");
  element.type = "button";
  element.textContent = text;
  if (className) element.className = className;
  element.addEventListener("click", action);
  return element;
}

function renderTasks() {
  const fragment = document.createDocumentFragment();
  for (const task of tasks) {
    const item = document.createElement("li");
    item.className = "task";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.setAttribute("aria-label", `Complete task: ${task.content}`);
    checkbox.addEventListener("change", () => completeTask(task, checkbox));
    const content = document.createElement("div");
    content.className = "task-content";
    const title = document.createElement("h2");
    title.className = "task-title";
    title.textContent = task.content;
    content.append(title);
    if (task.description) {
      const notes = document.createElement("p");
      notes.className = "task-notes";
      notes.textContent = task.description;
      content.append(notes);
    }
    if (task.due?.date) {
      const meta = document.createElement("p");
      meta.className = "task-meta";
      meta.textContent = `Due ${task.due.date}${task.due.is_recurring ? " · Repeats" : ""}`;
      content.append(meta);
    }
    const actions = document.createElement("div");
    actions.className = "task-actions";
    const edit = button("Edit", () => openEdit(task));
    edit.setAttribute("aria-label", `Edit task: ${task.content}`);
    const remove = button("Delete", () => openDelete(task), "danger");
    remove.setAttribute("aria-label", `Delete task: ${task.content}`);
    actions.append(edit, remove);
    item.append(checkbox, content, actions);
    fragment.append(item);
  }
  taskList.replaceChildren(fragment);
  byId("empty-state").hidden = tasks.length !== 0;
  byId("task-count").textContent = `${tasks.length} open ${tasks.length === 1 ? "task" : "tasks"}`;
  setBusy(busy);
}

async function loadTasks({ quiet = false } = {}) {
  if (loading) return;
  loading = true;
  setBusy(busy);
  byId("tasks-section").setAttribute("aria-busy", "true");
  if (!quiet) setMessage("status", "Loading tasks…");
  try {
    const data = await request(apiPath);
    if (!Array.isArray(data?.tasks)) throw new Error("The server returned an unexpected task list.");
    tasks = data.tasks;
    requiresRefresh = false;
    renderTasks();
    const time = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(new Date());
    byId("last-updated").textContent = `Updated ${time}`;
    setMessage("error", "");
    if (!quiet) setMessage("status", "");
  } catch (error) {
    if (!quiet) setMessage("status", "");
    setMessage("error", error.message);
    if (!byId("last-updated").textContent) byId("task-count").textContent = "Tasks unavailable";
    throw error;
  } finally {
    loading = false;
    setBusy(busy);
    byId("tasks-section").setAttribute("aria-busy", "false");
  }
}

async function mutate({ url, method = "POST", body = {}, success, onSuccess, errorId = "error" }) {
  if (busy || loading || requiresRefresh) return false;
  clearErrors();
  setBusy(true);
  setMessage("status", "Saving…");
  try {
    await request(url, method, body);
    onSuccess?.();
    setMessage("status", success);
    // Refresh after success so recurring tasks show their next occurrence.
    try {
      await loadTasks({ quiet: true });
    } catch {
      requiresRefresh = true;
      setMessage("error", "Your change was saved, but the task list could not be refreshed. Use Refresh to reload it.");
    }
    return true;
  } catch (error) {
    setMessage("status", "");
    // Creating and completing recurring tasks must not be retried on stale data.
    if (error.requiresRefresh && errorId === "error") requiresRefresh = true;
    setMessage(errorId, `${error.message}${requiresRefresh ? " Use Refresh before making another change." : ""}`);
    return false;
  } finally {
    setBusy(false);
  }
}

function taskPath(task) {
  return `${apiPath}/${encodeURIComponent(task.id)}`;
}

function openEdit(task) {
  if (busy || loading || requiresRefresh) return;
  editingTask = task;
  byId("edit-content").value = task.content;
  byId("edit-description").value = task.description || "";
  setMessage("edit-error", "");
  editDialog.showModal();
  byId("edit-content").focus();
}

function openDelete(task) {
  if (busy || loading || requiresRefresh) return;
  deletingTask = task;
  byId("delete-message").textContent = task.content;
  setMessage("delete-error", "");
  deleteDialog.showModal();
  byId("delete-cancel").focus();
}

async function completeTask(task, checkbox) {
  if (busy || loading || requiresRefresh) {
    checkbox.checked = false;
    return;
  }
  const completed = await mutate({
    url: `${taskPath(task)}/complete`,
    success: task.due?.is_recurring ? "Task completed. Its next occurrence is in Todoist." : "Task completed.",
  });
  if (!completed) checkbox.checked = false;
  else byId("refresh").focus();
}

function formData(prefix) {
  const content = byId(`${prefix}-content`);
  if (!content.value.trim()) {
    content.setCustomValidity("Enter a task title.");
    content.reportValidity();
    return null;
  }
  return { content: content.value.trim(), description: byId(`${prefix}-description`).value };
}

for (const id of ["new-content", "edit-content"]) {
  byId(id).addEventListener("input", (event) => event.target.setCustomValidity(""));
}

createForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const body = formData("new");
  if (!body) return;
  const added = await mutate({
    url: apiPath,
    body,
    success: "Task added.",
    onSuccess: () => createForm.reset(),
  });
  if (added) byId("new-content").focus();
});

editForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const body = formData("edit");
  if (!body || !editingTask) return;
  const saved = await mutate({
    url: taskPath(editingTask),
    body,
    success: "Changes saved.",
    errorId: "edit-error",
    onSuccess: () => editDialog.close(),
  });
  if (saved) byId("refresh").focus();
});

deleteForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!deletingTask) return;
  const deleted = await mutate({
    url: taskPath(deletingTask),
    method: "DELETE",
    success: "Task deleted.",
    errorId: "delete-error",
    onSuccess: () => deleteDialog.close(),
  });
  if (deleted) byId("refresh").focus();
});

byId("edit-cancel").addEventListener("click", () => editDialog.close());
byId("delete-cancel").addEventListener("click", () => deleteDialog.close());
for (const dialog of [editDialog, deleteDialog]) {
  dialog.addEventListener("cancel", (event) => {
    if (busy) event.preventDefault();
  });
}
editDialog.addEventListener("close", () => { editingTask = null; });
deleteDialog.addEventListener("close", () => { deletingTask = null; });
byId("refresh").addEventListener("click", () => loadTasks().catch(() => {}));

function refreshWhenIdle() {
  if (document.hidden || busy || loading || editDialog.open || deleteDialog.open || taskList.contains(document.activeElement)) return;
  loadTasks({ quiet: true }).catch(() => {});
}

setInterval(refreshWhenIdle, 60000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refreshWhenIdle();
});
loadTasks().catch(() => {});
