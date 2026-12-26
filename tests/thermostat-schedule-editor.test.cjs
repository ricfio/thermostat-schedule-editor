const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

class MockHTMLElement {
  constructor() {
    this.shadowRoot = {
      activeElement: null,
      addEventListener() {},
      querySelectorAll() {
        return [];
      },
      querySelector() {
        return null;
      },
    };
  }

  attachShadow() {
    return this.shadowRoot;
  }
}

function createCard() {
  const context = {
    HTMLElement: MockHTMLElement,
    customElements: { define() {} },
    window: {},
    console: { log() {} },
    Date,
    Map,
    Promise,
    setTimeout,
  };
  const source = fs.readFileSync(
    path.join(__dirname, "../dist/thermostat-schedule-editor.js"),
    "utf8"
  );

  vm.runInNewContext(
    `${source}\nglobalThis.Card = ThermostatScheduleEditor;`,
    context
  );

  return new context.Card();
}

test("TP-WGZBA configuration defaults to twelve slots", () => {
  const card = createCard();
  const program = { entity: "text.thermostat_weekly_schedule_monday" };

  card.setConfig({
    edit_schedule_group_entity: "select.thermostat_schedule_group_to_edit",
    programs: [program],
  });

  assert.equal(card._format(program), "tpwgzba");
  assert.equal(card._maxSlots(program), 12);
  assert.equal(card._maxSlots({ ...program, max_slots: 6 }), 6);

  for (let i = 0; i < 12; i += 1) {
    card._onAction({ dataset: { action: "add" } });
  }
  assert.equal(card._draft().slots.length, 12);
  card._onAction({ dataset: { action: "add" } });
  assert.equal(card._draft().slots.length, 12);
});

test("changing TP-WGZBA groups keeps schedules and dirty drafts isolated", async () => {
  const card = createCard();
  const groupEntity = "select.thermostat_schedule_group_to_edit";
  const activeEntity = "select.thermostat_schedule_active_group";
  const scheduleEntity = "text.thermostat_weekly_schedule_monday";
  const states = {
    [groupEntity]: {
      entity_id: groupEntity,
      state: "1",
      last_reported: "2026-12-26T17:00:00Z",
    },
    [activeEntity]: { entity_id: activeEntity, state: "3" },
    [scheduleEntity]: {
      entity_id: scheduleEntity,
      state: "00:00/18 08:00/21",
      last_reported: "2026-12-26T17:00:00Z",
      last_updated: "2026-12-26T17:00:00Z",
    },
  };
  const serviceCalls = [];
  const hass = {
    states,
    async callService(domain, service, data) {
      serviceCalls.push({ domain, service, data });
      states[groupEntity].state = data.option;
      states[groupEntity].last_reported = "2026-12-26T17:00:01Z";
      states[scheduleEntity].state =
        data.option === "2"
          ? "00:00/17 07:00/20 12:00/19"
          : "00:00/18 08:00/21";
      states[scheduleEntity].last_reported = "2026-12-26T17:00:01Z";
      states[scheduleEntity].last_updated = "2026-12-26T17:00:01Z";
    },
    async callWS() {
      return Object.values(states).map((state) => ({ ...state }));
    },
  };

  card.setConfig({
    edit_schedule_group_entity: groupEntity,
    active_schedule_group_entity: activeEntity,
    programs: [{ entity: scheduleEntity }],
  });
  card.hass = hass;
  assert.match(card.shadowRoot.innerHTML, /Gruppo da modificare/);
  assert.match(card.shadowRoot.innerHTML, /Gruppo attivo in modalità Auto: 3/);

  await card._selectScheduleGroup("2");

  assert.equal(serviceCalls.length, 1);
  assert.equal(serviceCalls[0].domain, "select");
  assert.equal(serviceCalls[0].service, "select_option");
  assert.equal(serviceCalls[0].data.entity_id, groupEntity);
  assert.equal(serviceCalls[0].data.option, "2");
  assert.equal(card._scheduleGroup(), "2");
  assert.equal(card._draft().slots.length, 3);
  assert.equal(card._drafts[`1:${scheduleEntity}`].slots.length, 2);
  assert.equal(states[activeEntity].state, "3");

  card._draft().slots[0].temp = 22;
  card._draft().dirty = true;
  await card._selectScheduleGroup("3");

  assert.equal(serviceCalls.length, 2);
  assert.equal(serviceCalls[1].data.option, "3");
  assert.equal(card._scheduleGroup(), "3");
  assert.equal(card._drafts[`2:${scheduleEntity}`].dirty, true);

  await card._selectScheduleGroup("2");
  assert.equal(serviceCalls.length, 3);
  assert.equal(card._scheduleGroup(), "2");
  assert.equal(card._draft().slots[0].temp, 22);
  assert.equal(card._draft().dirty, true);
});
