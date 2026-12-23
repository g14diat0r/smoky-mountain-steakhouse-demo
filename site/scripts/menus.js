(function () {
  "use strict";

  function setupTabs(tablist) {
    var tabs = Array.prototype.slice.call(tablist.querySelectorAll('[role="tab"]'));
    if (!tabs.length) {
      return;
    }

    function activate(tab, setFocus) {
      tabs.forEach(function (item) {
        var selected = item === tab;
        var panelId = item.getAttribute("aria-controls");
        var panel = panelId ? document.getElementById(panelId) : null;
        item.setAttribute("aria-selected", selected ? "true" : "false");
        item.tabIndex = selected ? 0 : -1;
        if (panel) {
          panel.hidden = !selected;
        }
      });
      if (setFocus) {
        tab.focus();
      }
    }

    tabs.forEach(function (tab, index) {
      tab.addEventListener("click", function () {
        activate(tab, false);
      });

      tab.addEventListener("keydown", function (event) {
        var nextIndex = index;
        if (event.key === "ArrowRight" || event.key === "ArrowDown") {
          nextIndex = (index + 1) % tabs.length;
        } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
          nextIndex = (index - 1 + tabs.length) % tabs.length;
        } else if (event.key === "Home") {
          nextIndex = 0;
        } else if (event.key === "End") {
          nextIndex = tabs.length - 1;
        } else {
          return;
        }
        event.preventDefault();
        activate(tabs[nextIndex], true);
      });
    });
  }

  function setupDemoForms() {
    var forms = document.querySelectorAll("[data-demo-form]");
    Array.prototype.forEach.call(forms, function (form) {
      form.addEventListener("submit", function (event) {
        event.preventDefault();
        var notice = form.querySelector("[data-demo-notice]");
        if (notice) {
          notice.hidden = false;
          notice.focus();
        }
      });
    });
  }

  document.querySelectorAll('[role="tablist"]').forEach(setupTabs);
  setupDemoForms();
})();
