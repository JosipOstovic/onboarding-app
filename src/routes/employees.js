const express = require("express");
const db = require("../db");

const router = express.Router();

function suggestStatusFromProgress(progressPct) {
  if (progressPct === 0) return "Offer accepted";
  if (progressPct <= 25) return "Pre-boarding";
  if (progressPct <= 60) return "Day 1";
  if (progressPct <= 99) return "Week 1";
  return "Completed";
}

function applyAutoStatus(employeeId, cb) {
  // 1) uzmi employee status + mode
  db.get(
    `SELECT status, status_mode FROM employees WHERE id = ?`,
    [employeeId],
    (err, emp) => {
      if (err) return cb?.(err);
      if (!emp) return cb?.(null);

      // Ako je manual mode ili On hold, ne diramo status
      if (emp.status === "On hold" || emp.status_mode !== "auto") {
        return cb?.(null);
      }

      // 2) izračunaj progress iz taskova
      db.get(
        `SELECT 
           COUNT(*) AS total,
           SUM(CASE WHEN done = 1 THEN 1 ELSE 0 END) AS doneCount
         FROM tasks
         WHERE employee_id = ?`,
        [employeeId],
        (err2, row) => {
          if (err2) return cb?.(err2);

          const total = row.total || 0;
          const doneCount = row.doneCount || 0;
          const progressPct =
            total === 0 ? 0 : Math.round((doneCount / total) * 100); // izračun postotka

          const suggested = suggestStatusFromProgress(progressPct); // suggested status

          if (suggested === emp.status) return cb?.(null);

          // 3) postavi status
          db.run(
            `UPDATE employees SET status = ? WHERE id = ?`,
            [suggested, employeeId],
            (err3) => {
              if (err3) return cb?.(err3);

              // 4) log u history
              db.run(
                `INSERT INTO status_history (employee_id, old_status, new_status, changed_by)
                 VALUES (?, ?, ?, ?)`,
                [employeeId, emp.status, suggested, "System"],
                () => cb?.(null),
              );
            },
          );
        },
      );
    },
  );
}

// LIST + SEARCH
router.get("/", (req, res) => {
  const q = (req.query.q || "").trim();
  const status = (req.query.status || "").trim();

  const where = [];
  const params = [];

  if (q) {
    where.push(
      `(first_name LIKE ? OR last_name LIKE ? OR email LIKE ? OR department LIKE ? OR role LIKE ?)`,
    );
    params.push(...Array(5).fill(`%${q}%`));
  }

  if (status) {
    where.push(`status = ?`);
    params.push(status);
  }

  const sql = `
    SELECT * FROM employees
    ${where.length ? "WHERE " + where.join(" AND ") : ""}
    ORDER BY id DESC
  `;

  db.all(sql, params, (err, employees) => {
    if (err) return res.status(500).send("DB error");
    res.render("employees/index", {
      title: "Zaposlenici",
      employees,
      q,
      status,
    });
  });
});

// NEW FORM
router.get("/new", (req, res) => {
  res.render("employees/new", {
    title: "Novi zaposlenik",
    error: null,
    form: {},
  });
});

// CREATE
router.post("/", (req, res) => {
  const {
    first_name,
    last_name,
    email,
    phone,
    role,
    department,
    start_date,
    status,
  } = req.body;

  if (!first_name || !last_name || !email) {
    return res.render("employees/new", {
      error: "Ime, prezime i email su obavezni.",
      form: req.body,
    });
  }

  const sql = `
    INSERT INTO employees (first_name, last_name, email, phone, role, department, start_date, status, status_mode)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;

  db.run(
    sql,
    [
      first_name.trim(),
      last_name.trim(),
      email.trim().toLowerCase(),
      phone?.trim() || null,
      role?.trim() || null,
      department?.trim() || null,
      start_date || null,
      status || "Offer accepted",
      "auto",
    ],
    function (err) {
      if (err) {
        const msg = err.message.includes("UNIQUE")
          ? "Email već postoji u sustavu."
          : "Greška pri spremanju u bazu.";
        return res.render("employees/new", { error: msg, form: req.body });
      }

      // auto-kreiraj početni status history entry
      const employeeId = this.lastID;
      db.run(
        `INSERT INTO status_history (employee_id, old_status, new_status, changed_by) VALUES (?, ?, ?, ?)`,
        [employeeId, null, status || "Offer accepted", "HR"],
      );

      // (opcionalno) auto-kreiraj default onboarding taskove
      const defaults = [
        { title: "Kreirati korisnički račun", owner: "IT" },
        { title: "Pripremiti ugovor i dokumente", owner: "HR" },
        { title: "Dodijeliti mentora/buddyja", owner: "Manager" },
        { title: "Uvod u tim i procese", owner: "Manager" },
      ];

      const stmt = db.prepare(`
        INSERT INTO tasks (employee_id, title, owner) VALUES (?, ?, ?)
      `);

      defaults.forEach((t) => stmt.run(employeeId, t.title, t.owner));
      stmt.finalize(() => res.redirect(`/employees/${employeeId}`));
    },
  );
});

// EDIT FORM
router.get("/:id/edit", (req, res) => {
  const id = req.params.id;

  db.get(`SELECT * FROM employees WHERE id = ?`, [id], (err, employee) => {
    if (err) return res.status(500).send("DB error");
    if (!employee) return res.status(404).send("Zaposlenik ne postoji.");

    res.render("employees/edit", {
      title: "Uredi zaposlenika",
      error: null,
      employee,
    });
  });
});

// UPDATE (with gating for Completed)
router.post("/:id", (req, res) => {
  const id = req.params.id;

  const {
    first_name,
    last_name,
    email,
    phone,
    role,
    department,
    start_date,
    status,
    status_mode,
  } = req.body;

  if (!first_name || !last_name || !email) {
    return res.render("employees/edit", {
      title: "Uredi zaposlenika",
      error: "Ime, prezime i email su obavezni.",
      employee: { id, ...req.body },
    });
  }

  // 1) prvo dohvati stari status iz baze
  db.get(`SELECT status FROM employees WHERE id = ?`, [id], (err, row) => {
    if (err) return res.status(500).send("DB error");
    if (!row) return res.status(404).send("Zaposlenik ne postoji.");

    const oldStatus = row.status;
    const newStatus = status || "Offer accepted";
    const newMode = status_mode === "auto" ? "auto" : "manual";

    const doUpdate = () => {
      const sql = `
        UPDATE employees
        SET first_name = ?, last_name = ?, email = ?, phone = ?, role = ?, department = ?, start_date = ?, status = ?, status_mode = ?
        WHERE id = ?
      `;

      db.run(
        sql,
        [
          first_name.trim(),
          last_name.trim(),
          email.trim().toLowerCase(),
          phone?.trim() || null,
          role?.trim() || null,
          department?.trim() || null,
          start_date || null,
          newStatus,
          newMode,
          id,
        ],
        function (err2) {
          if (err2) {
            const msg = err2.message.includes("UNIQUE")
              ? "Email već postoji u sustavu."
              : "Greška pri spremanju u bazu.";

            return res.render("employees/edit", {
              title: "Uredi zaposlenika",
              error: msg,
              employee: { id, ...req.body },
            });
          }

          // upiši u history samo ako se status promijenio
          if (oldStatus !== newStatus) {
            db.run(
              `INSERT INTO status_history (employee_id, old_status, new_status, changed_by) VALUES (?, ?, ?, ?)`,
              [id, oldStatus, newStatus, "HR"],
            );
          }

          res.redirect(`/employees/${id}`);
        },
      );
    };

    // GATING: ne može Completed dok postoje open taskovi
    if (newStatus === "Completed") {
      db.get(
        `SELECT COUNT(*) AS openCount FROM tasks WHERE employee_id = ? AND done = 0`,
        [id],
        (errC, rowC) => {
          if (errC) return res.status(500).send("DB error");

          if (rowC.openCount > 0) {
            return res.render("employees/edit", {
              title: "Uredi zaposlenika",
              error: `Ne možeš postaviti status na "Completed" dok postoje otvoreni zadaci (${rowC.openCount}).`,
              employee: { id, ...req.body, status: newStatus },
            });
          }

          return doUpdate();
        },
      );
    } else {
      return doUpdate();
    }
  });
});

// DETAILS (employee + tasks + history + progress)
router.get("/:id", (req, res) => {
  const id = req.params.id;

  db.get(`SELECT * FROM employees WHERE id = ?`, [id], (err, employee) => {
    if (err) return res.status(500).send("DB error");
    if (!employee) return res.status(404).send("Zaposlenik ne postoji.");

    db.all(
      `SELECT * FROM tasks WHERE employee_id = ? ORDER BY done ASC, id ASC`,
      [id],
      (err2, tasks) => {
        if (err2) return res.status(500).send("DB error");

        db.all(
          `SELECT * FROM status_history WHERE employee_id = ? ORDER BY changed_at DESC, id DESC`,
          [id],
          (err3, history) => {
            if (err3) return res.status(500).send("DB error");

            const totalTasks = tasks.length;
            const doneTasks = tasks.filter((t) => t.done).length;
            const progressPct =
              totalTasks === 0 ? 0 : Math.round((doneTasks / totalTasks) * 100);

            res.render("employees/show", {
              title: "Detalji zaposlenika",
              employee,
              tasks,
              history,
              totalTasks,
              doneTasks,
              progressPct,
            });
          },
        );
      },
    );
  });
});

// TOGGLE TASK DONE
router.post("/:id/tasks/:taskId/toggle", (req, res) => {
  const { id, taskId } = req.params;

  db.get(
    `SELECT done FROM tasks WHERE id = ? AND employee_id = ?`,
    [taskId, id],
    (err, row) => {
      if (err) return res.status(500).send("DB error");
      if (!row) return res.status(404).send("Task ne postoji.");

      const newDone = row.done ? 0 : 1;

      db.run(
        `UPDATE tasks SET done = ? WHERE id = ?`,
        [newDone, taskId],
        (err2) => {
          if (err2) return res.status(500).send("DB error");

          // auto-suggest status (samo ako je employee u auto modu i nije On hold)
          applyAutoStatus(id, () => res.redirect(`/employees/${id}`));
        },
      );
    },
  );
});

// ADD TASK
router.post("/:id/tasks", (req, res) => {
  const employeeId = req.params.id;
  const { title, owner, due_date } = req.body;

  if (!title || !owner) {
    return res.redirect(`/employees/${employeeId}`);
  }

  db.run(
    `INSERT INTO tasks (employee_id, title, owner, due_date) VALUES (?, ?, ?, ?)`,
    [employeeId, title.trim(), owner.trim(), due_date || null],
    (err) => {
      if (err) return res.status(500).send("DB error");
      applyAutoStatus(employeeId, () =>
        res.redirect(`/employees/${employeeId}`),
      );
    },
  );
});

// DELETE TASK
router.post("/:id/tasks/:taskId/delete", (req, res) => {
  const { id, taskId } = req.params;

  db.run(
    `DELETE FROM tasks WHERE id = ? AND employee_id = ?`,
    [taskId, id],
    (err) => {
      if (err) return res.status(500).send("DB error");
      applyAutoStatus(id, () => res.redirect(`/employees/${id}`));
    },
  );
});

module.exports = router;
