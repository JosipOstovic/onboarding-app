const express = require("express");
const path = require("path");
const expressLayouts = require("express-ejs-layouts");

require("./db"); // inicijalizira tablice

const employeesRouter = require("./routes/employees");

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(express.urlencoded({ extended: true })); // za form submit
app.use(express.json());
app.use("/public", express.static(path.join(__dirname, "routes", "public")));

// EJS + layouts
app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "routes", "views"));
app.use(expressLayouts);
app.set("layout", "layout");

// Routes
app.get("/", (req, res) => res.redirect("/employees"));
app.use("/employees", employeesRouter);

// 404
app.use((req, res) => {
  res.status(404).send("404 - Not Found");
});

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
