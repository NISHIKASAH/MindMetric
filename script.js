/* ==========================================================
   MindMetric – frontend logic
   Talks to the FastAPI backend: POST /predict
   ========================================================== */

(() => {
  "use strict";

  /* ---------- Configuration ---------- */
  const API_BASE_URL = "https://mindmetric-463e.onrender.com/";
  const PREDICT_URL = `${API_BASE_URL}/predict`;
  const REQUEST_TIMEOUT_MS = 15000;

  // Assumed score scale of your dataset (change if your model uses a different range)
  const SCORE_MAX = 10;
  const GOOD_THRESHOLD = 8;      // score >= 8  -> "Good"
  const MODERATE_THRESHOLD = 6;  // score >= 6  -> "Moderate", otherwise "Low"

  const COUNTRIES = [
    "India", "USA", "Canada", "Australia", "UK", "Germany", "France", "Italy", "Spain",
    "Brazil", "Mexico", "Argentina", "Japan", "China", "South Korea", "Singapore",
    "Indonesia", "Malaysia", "Thailand", "Vietnam", "Philippines", "Pakistan", "Bangladesh",
    "Nepal", "Bhutan", "Sri Lanka", "UAE", "Saudi Arabia", "Turkey", "Egypt", "Nigeria",
    "Kenya", "South Africa", "Russia", "Ukraine", "Poland", "Netherlands", "Sweden",
    "Norway", "Denmark", "Ireland", "New Zealand"
  ];

  /* ---------- Field rules (mirror the Pydantic StudentData model) ---------- */
  const FIELD_LABELS = {
    age: "Age",
    gender: "Gender",
    country: "Country",
    academic_level: "Academic level",
    most_used_platform: "Most used platform",
    purpose_of_use: "Purpose of use",
    avg_daily_usage_hours: "Daily usage hours",
    daily_unlocks: "Phone unlocks",
    study_hours: "Study hours",
    physical_activity_hours: "Physical activity hours",
    sleep_hours_per_night: "Sleep hours",
    stress_level: "Stress level"
  };

  const RULES = {
    age:                     { type: "int",    min: 10, max: 100 },
    gender:                  { type: "choice" },
    country:                 { type: "text" },
    academic_level:          { type: "choice" },
    most_used_platform:      { type: "choice" },
    purpose_of_use:          { type: "choice" },
    avg_daily_usage_hours:   { type: "float",  min: 0, max: 24 },
    daily_unlocks:           { type: "int",    min: 0 },
    study_hours:             { type: "float",  min: 0, max: 24 },
    physical_activity_hours: { type: "float",  min: 0, max: 24 },
    sleep_hours_per_night:   { type: "float",  min: 0, max: 24 },
    stress_level:            { type: "choice" }
  };

  /* ---------- DOM ---------- */
  const form = document.getElementById("predict-form");
  const submitBtn = document.getElementById("submit-btn");
  const submitLabel = submitBtn.querySelector(".btn-label");
  const formAlert = document.getElementById("form-alert");
  const resultCard = document.getElementById("result-card");
  const retryBtn = document.getElementById("retry-btn");

  const gaugeFill = document.getElementById("gauge-fill");
  const scoreValue = document.getElementById("score-value");
  const scoreMax = document.getElementById("score-max");
  const scoreBand = document.getElementById("score-band");
  const scoreMessage = document.getElementById("score-message");
  const summary = document.getElementById("summary");

  const errorTitle = document.getElementById("error-title");
  const errorMessage = document.getElementById("error-message");
  const errorList = document.getElementById("error-list");

  const GAUGE_CIRCUMFERENCE = 2 * Math.PI * 60;
  let isLoading = false;

  /* ---------- Init ---------- */
  document.getElementById("api-url-label").textContent = API_BASE_URL;
  scoreMax.textContent = `out of ${SCORE_MAX}`;

  const countryList = document.getElementById("country-list");
  COUNTRIES.forEach((name) => {
    const option = document.createElement("option");
    option.value = name;
    countryList.appendChild(option);
  });

  /* ---------- Helpers ---------- */
  function setState(state) {
    resultCard.dataset.state = state;
  }

  function setLoading(loading) {
    isLoading = loading;
    submitBtn.disabled = loading;
    submitBtn.classList.toggle("is-loading", loading);
    submitLabel.textContent = loading ? "Predicting…" : "Predict score";
  }

  function getFieldWrapper(name) {
    return document.getElementById(`field-${name}`);
  }

  function showFieldError(name, message) {
    const wrapper = getFieldWrapper(name);
    const errEl = document.getElementById(`err-${name}`);
    if (!wrapper || !errEl) return false;
    wrapper.classList.add("has-error");
    errEl.textContent = message;
    return true;
  }

  function clearFieldError(name) {
    const wrapper = getFieldWrapper(name);
    const errEl = document.getElementById(`err-${name}`);
    if (wrapper) wrapper.classList.remove("has-error");
    if (errEl) errEl.textContent = "";
  }

  function clearAllErrors() {
    Object.keys(RULES).forEach(clearFieldError);
    formAlert.hidden = true;
    formAlert.textContent = "";
  }

  function showFormAlert(message) {
    formAlert.textContent = message;
    formAlert.hidden = false;
  }

  function getRawValue(name) {
    if (RULES[name].type === "choice" && form.elements[name] instanceof RadioNodeList) {
      return form.elements[name].value;
    }
    return (form.elements[name].value || "").trim();
  }

  function focusField(name) {
    const wrapper = getFieldWrapper(name);
    const target = wrapper && wrapper.querySelector("input, select");
    if (target) target.focus({ preventScroll: false });
  }

  /* ---------- Client-side validation ---------- */
  function validate() {
    const errors = {};
    const values = {};

    for (const [name, rule] of Object.entries(RULES)) {
      const raw = getRawValue(name);
      const label = FIELD_LABELS[name];

      if (raw === "") {
        errors[name] = rule.type === "choice" || rule.type === "text"
          ? `Select or enter ${label.toLowerCase()}.`
          : `Enter ${label.toLowerCase()}.`;
        continue;
      }

      if (rule.type === "int" || rule.type === "float") {
        const num = Number(raw);

        if (!Number.isFinite(num)) {
          errors[name] = "Enter a valid number.";
          continue;
        }
        if (rule.type === "int" && !Number.isInteger(num)) {
          errors[name] = "Enter a whole number.";
          continue;
        }
        if (rule.min !== undefined && num < rule.min) {
          errors[name] = `Must be at least ${rule.min}.`;
          continue;
        }
        if (rule.max !== undefined && num > rule.max) {
          errors[name] = `Must be ${rule.max} or less.`;
          continue;
        }
        values[name] = num;
      } else {
        values[name] = raw;
      }
    }

    return { errors, values };
  }

  /* ---------- API call ---------- */
  class ApiError extends Error {
    constructor(kind, message, details = []) {
      super(message);
      this.kind = kind;       // "validation" | "server" | "network" | "timeout" | "response"
      this.details = details; // [{ field, message }]
    }
  }

  async function requestPrediction(payload) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    let response;
    try {
      response = await fetch(PREDICT_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal
      });
    } catch (err) {
      if (err.name === "AbortError") {
        throw new ApiError("timeout", "The server took too long to respond. Please try again.");
      }
      throw new ApiError(
        "network",
        `Could not reach the API at ${API_BASE_URL}. Check that the FastAPI server is running and try again.`
      );
    } finally {
      clearTimeout(timer);
    }

    let body = null;
    try {
      body = await response.json();
    } catch {
      /* body is not JSON */
    }

    if (!response.ok) {
      // FastAPI validation errors: { detail: [{ loc: ["body", "age"], msg: "...", type: "..." }] }
      if (response.status === 422 && body && Array.isArray(body.detail)) {
        const details = body.detail.map((item) => {
          const loc = Array.isArray(item.loc) ? item.loc : [];
          const field = loc.find((part) => typeof part === "string" && part in RULES) || null;
          return { field, message: item.msg || "Invalid value." };
        });
        throw new ApiError("validation", "The server rejected some of the values.", details);
      }

      const detailText = body && typeof body.detail === "string" ? body.detail : "";
      if (response.status >= 500) {
        throw new ApiError(
          "server",
          "The model hit an error while predicting. Check the terminal running uvicorn for details." +
            (detailText ? ` (${detailText})` : "")
        );
      }
      throw new ApiError("server", detailText || `Request failed with status ${response.status}.`);
    }

    if (!body || typeof body.predicted_health_score !== "number") {
      throw new ApiError("response", "The server replied, but the score was missing from the response.");
    }
    return body.predicted_health_score;
  }

  /* ---------- Rendering ---------- */
  function animateNumber(el, to, duration = 1100) {
    const start = performance.now();
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduceMotion) {
      el.textContent = to.toFixed(1);
      return;
    }
    function frame(now) {
      const t = Math.min((now - start) / duration, 1);
      const eased = 1 - Math.pow(1 - t, 3);
      el.textContent = (to * eased).toFixed(1);
      if (t < 1) requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }

  function describeBand(score) {
    if (score >= GOOD_THRESHOLD) {
      return {
        key: "good",
        label: "Good wellbeing",
        text: "Habits in this profile are associated with a healthy mental wellbeing score."
      };
    }
    if (score >= MODERATE_THRESHOLD) {
      return {
        key: "moderate",
        label: "Moderate wellbeing",
        text: "Some habits in this profile may be affecting wellbeing. Sleep and screen time are good places to look."
      };
    }
    return {
      key: "low",
      label: "Low wellbeing",
      text: "This profile is associated with a lower score. Reducing screen time and improving sleep may help."
    };
  }

  function renderSummary(values) {
    const items = [
      ["Daily usage", `${values.avg_daily_usage_hours} h`],
      ["Sleep", `${values.sleep_hours_per_night} h`],
      ["Platform", values.most_used_platform],
      ["Stress", values.stress_level]
    ];
    summary.innerHTML = "";
    items.forEach(([term, desc]) => {
      const wrap = document.createElement("div");
      const dt = document.createElement("dt");
      const dd = document.createElement("dd");
      dt.textContent = term;
      dd.textContent = desc;
      wrap.append(dt, dd);
      summary.appendChild(wrap);
    });
  }

  function renderResult(score, values) {
    const band = describeBand(score);
    const ratio = Math.max(0, Math.min(score / SCORE_MAX, 1));

    resultCard.dataset.band = band.key;
    scoreBand.textContent = band.label;
    scoreMessage.textContent = band.text;
    renderSummary(values);

    setState("success");

    // Start from empty, then animate to the value
    scoreValue.textContent = "0.0";
    gaugeFill.style.strokeDashoffset = GAUGE_CIRCUMFERENCE;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        gaugeFill.style.strokeDashoffset = GAUGE_CIRCUMFERENCE * (1 - ratio);
        animateNumber(scoreValue, score);
      });
    });
  }

  function renderError(title, message, details = []) {
    errorTitle.textContent = title;
    errorMessage.textContent = message;
    errorList.innerHTML = "";
    details.forEach((text) => {
      const li = document.createElement("li");
      li.textContent = text;
      errorList.appendChild(li);
    });
    setState("error");
  }

  function scrollToResultOnSmallScreens() {
    if (window.matchMedia("(max-width: 920px)").matches) {
      resultCard.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  /* ---------- Handle server-side errors ---------- */
  function handleApiError(err) {
    if (err.kind === "validation") {
      const unmatched = [];
      let firstField = null;

      err.details.forEach(({ field, message }) => {
        if (field && showFieldError(field, message)) {
          firstField = firstField || field;
        } else {
          unmatched.push(message);
        }
      });

      showFormAlert("Some values were not accepted. Check the highlighted fields.");
      renderError(
        "Check your inputs",
        "The server could not accept the data you sent.",
        err.details.map(({ field, message }) =>
          field ? `${FIELD_LABELS[field]}: ${message}` : message
        )
      );
      if (firstField) focusField(firstField);
      return;
    }

    const titles = {
      network: "Can't reach the server",
      timeout: "Request timed out",
      server: "Prediction failed",
      response: "Unexpected response"
    };
    renderError(titles[err.kind] || "Something went wrong", err.message);
  }

  /* ---------- Events ---------- */
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (isLoading) return;

    clearAllErrors();
    const { errors, values } = validate();
    const errorNames = Object.keys(errors);

    if (errorNames.length > 0) {
      errorNames.forEach((name) => showFieldError(name, errors[name]));
      showFormAlert(
        errorNames.length === 1
          ? "One field needs your attention."
          : `${errorNames.length} fields need your attention.`
      );
      focusField(errorNames[0]);
      return;
    }

    setLoading(true);
    setState("loading");
    scrollToResultOnSmallScreens();

    try {
      const score = await requestPrediction(values);
      renderResult(score, values);
    } catch (err) {
      if (err instanceof ApiError) {
        handleApiError(err);
      } else {
        console.error(err);
        renderError("Something went wrong", "An unexpected error occurred. Please try again.");
      }
    } finally {
      setLoading(false);
    }
  });

  // Clear an error as soon as the user edits that field
  form.addEventListener("input", (event) => {
    const name = event.target.name;
    if (name && name in RULES) clearFieldError(name);
  });
  form.addEventListener("change", (event) => {
    const name = event.target.name;
    if (name && name in RULES) clearFieldError(name);
  });

  form.addEventListener("reset", () => {
    clearAllErrors();
    setState("idle");
    delete resultCard.dataset.band;
  });

  retryBtn.addEventListener("click", () => {
    setState("idle");
    form.requestSubmit();
  });
})();
