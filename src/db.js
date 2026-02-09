const sqlite3 = require("sqlite3").verbose();
const path = require("path");

const dbPath = path.join(__dirname, "..", "database.sqlite");
const db = new sqlite3.Database(dbPath);

db.serialize(() => {
  db.run(`
    CREATE TABLE IF NOT EXISTS employees (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      first_name TEXT NOT NULL,
      last_name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      phone TEXT,
      role TEXT,
      department TEXT,
      start_date TEXT,
      status TEXT NOT NULL DEFAULT 'Offer accepted',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);

  db.all(`PRAGMA table_info(employees)`, (err, columns) => {
    if (err) return;

    const hasStatusMode = columns.some((c) => c.name === "status_mode");
    if (!hasStatusMode) {
      db.run(
        `ALTER TABLE employees ADD COLUMN status_mode TEXT NOT NULL DEFAULT 'auto'`,
      );
    }
  });

  db.run(`
    CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      owner TEXT NOT NULL, -- npr. HR, IT, Manager, Employee
      due_date TEXT,
      done INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS status_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      employee_id INTEGER NOT NULL,
      old_status TEXT,
      new_status TEXT NOT NULL,
      changed_by TEXT NOT NULL DEFAULT 'HR',
      changed_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (employee_id) REFERENCES employees(id) ON DELETE CASCADE
    )
  `);
});

module.exports = db;
