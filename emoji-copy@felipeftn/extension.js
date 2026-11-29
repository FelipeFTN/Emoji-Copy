/*
    Copyright 2017-2022 Romain F. T.
    Copyright 2023 FelipeFTN

    This program is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

    This program is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    GNU General Public License for more details.

    You should have received a copy of the GNU General Public License
    along with this program.  If not, see <http://www.gnu.org/licenses/>.
*/

import St from "gi://St";
import Meta from "gi://Meta";
import Gio from "gi://Gio";
import GLib from "gi://GLib";
import Shell from "gi://Shell";

import * as Main from "resource:///org/gnome/shell/ui/main.js";

import * as PanelMenu from "resource:///org/gnome/shell/ui/panelMenu.js";
import * as PopupMenu from "resource:///org/gnome/shell/ui/popupMenu.js";

import {
  Extension,
  gettext as _,
} from "resource:///org/gnome/shell/extensions/extension.js";

import { EmojiButton } from "./emojiButton.js";
import { EmojiCategory } from "./emojiCategory.js";
import { EmojiSearchItem } from "./emojiSearchItem.js";

export default class EmojiCopy extends Extension {
  // GNOME Shell enables extensions one after the other and awaits enable(),
  // and that happens while the startup animation is still pending. Importing
  // handlers/sql.js pulls in sql.js (~1.3 MB) and loading the database takes
  // long enough to delay the animation, so enable() stays synchronous and the
  // work happens in _init(), after the shell has finished starting up.
  enable() {
    // Identifies this enable() cycle: disable() and a new enable() both make
    // any _init() still running bail out instead of building the UI twice.
    const token = (this._initToken = Symbol());
    this._init(token).catch((e) => {
      if (token !== this._initToken) {
        return;
      }
      console.error("Emoji Copy failed to start:", e);
      Main.notifyError(_("Emoji Copy"), `${e.message ?? e}`);
      this.sqlite?.destroy();
      this.sqlite = null;
    });
  }

  async _init(token) {
    if (Main.layoutManager._startingUp) {
      // Startup only: wait for the shell's own animation instead of competing
      // with it.
      await new Promise((resolve) => {
        const id = Main.layoutManager.connect("startup-complete", () => {
          Main.layoutManager.disconnect(id);
          resolve();
        });
      });
    }
    if (token !== this._initToken) {
      return;
    }

    this.timeoutSourceId = null;
    this._settings = this.getSettings();
    this.position = this._settings.get_string("position");
    // Text collected by the "stay" actions while "copy-on-close" is on;
    // null when there is nothing to copy on close.
    this.pendingClipboard = null;

    // Lazy so that sql.js is not parsed during startup. It also promisifies
    // Gio.File.load_contents_async, which _loadCustomEmojis() relies on, so
    // it has to be imported first.
    const { SQLite } = await import("./handlers/sql.js");
    if (token !== this._initToken) {
      return;
    }

    // Kept in a local too: a disable()/enable() that races this _init() swaps
    // this.sqlite for its own instance, and the bail-out below must destroy
    // this one, not the newer one.
    const sqlite = new SQLite();
    this.sqlite = sqlite;
    await sqlite.initializeDB(this.path);
    await this._loadCustomEmojis(sqlite);
    if (token !== this._initToken) {
      // Disabled while the database was loading.
      sqlite.destroy();
      if (this.sqlite === sqlite) {
        this.sqlite = null;
      }
      return;
    }

    this.super_btn = new PanelMenu.Button(0.0, _("Emoji Copy"), false);
    let box = new St.BoxLayout();
    let icon = new St.Icon({
      icon_name: "face-cool-symbolic",
      style_class: "system-status-icon emotes-icon",
    });
    box.add_child(icon);

    this.super_btn.add_child(box);
    this.super_btn.visible = this._settings.get_boolean("always-show");

    // Remove any stale indicator from a previous enable/disable cycle
    // (e.g. after screen lock/unlock) to avoid "Extension point conflict"
    const existingIndicator = Main.panel.statusArea[this.uuid];
    if (existingIndicator) {
      existingIndicator.destroy();
    }

    Main.panel.addToStatusArea(
      this.uuid,
      this.super_btn,
      0,
      "right",
    );

    this._cursorAnchor = new St.Widget({
      width: 1,
      height: 1,
      opacity: 0,
      reactive: false,
    });
    Main.uiGroup.add_child(this._cursorAnchor);

    this.super_btn.menu.connectObject(
      "open-state-changed",
      this._onOpenStateChanged.bind(this),
      this,
    );

    let nbCols = this._settings.get_int("nbcols");

    this._createAllCategories(nbCols);

    this._renderPanelMenuHeaderBox();

    this.searchItem = new EmojiSearchItem(this, nbCols);

    // The constructor already built the recents row; building a second one
    // here would orphan the first.
    let recentlyUsed = this.searchItem.recentlyUsedItem;

    if (this.position === "top") {
      this.super_btn.menu.addMenuItem(this._buttonMenuItem);
      this.super_btn.menu.addMenuItem(this.searchItem.super_item);
      this.super_btn.menu.addMenuItem(recentlyUsed);
    }

    this._addAllCategories();

    if (this.position === "bottom") {
      this.super_btn.menu.addMenuItem(recentlyUsed);
      this.super_btn.menu.addMenuItem(this.searchItem.super_item);
      this.super_btn.menu.addMenuItem(this._buttonMenuItem);
    }

    if (this._settings.get_boolean("active-keybind")) {
      this._bindShortcut();
    }

    this._settings.connectObject(
      "changed::emojisize", () => {
        this.updateStyle();
      },
      "changed::always-show", () => {
        this.super_btn.visible = this._settings.get_boolean("always-show");
      },
      "changed::active-keybind", (settings) => {
        Main.wm.removeKeybinding("emoji-keybind");
        if (settings.get_boolean("active-keybind")) {
          this._bindShortcut();
        }
      },
      "changed::nbcols", () => {
        this.updateNbCols();
      },
      "changed::recent-rows", () => {
        this.searchItem._rebuildRecentsButtons();
      },
      this,
    );
  }

  disable() {
    // enable() returns before anything is built, so disable() can be called
    // while _init() is still waiting for startup or loading the database.
    // Dropping the token makes that _init() bail out. There is no early return
    // here: each step below undoes one thing and checks only its own state, so
    // a half-built extension still tears down what it did create.
    this._initToken = null;

    // Don't lose emojis collected in a menu that is still open, and keep
    // its picks in "recently used". Persist only: the menu is going away.
    this.flushPendingClipboard();
    this.searchItem?.commitPendingRecents(false);

    if (this._settings) {
      if (this._settings.get_boolean("active-keybind")) {
        Main.wm.removeKeybinding("emoji-keybind");
      }
      this._settings.disconnectObject(this);
    }

    if (this._cursorAnchor) {
      Main.uiGroup.remove_child(this._cursorAnchor);
      this._cursorAnchor.destroy();
      this._cursorAnchor = null;
    }

    this.super_btn?.menu.disconnectObject(this);

    if (this.timeoutSourceId) {
      GLib.Source.remove(this.timeoutSourceId);
      this.timeoutSourceId = null;
    }

    // The restore-clipboard timer lives on the extension, so no button
    // destroy() reaches it. Drop it and put the user's clipboard back now:
    // leaving the source running calls back into a disposed menu, and dropping
    // the timer alone keeps the emoji in the clipboard with no callback left
    // to clear it. _clipboardBeforeRestore is set as soon as the emoji is
    // written, so it also covers a disable that lands before the timer exists.
    if (this._restoreTimeoutId) {
      GLib.Source.remove(this._restoreTimeoutId);
      this._restoreTimeoutId = null;
    }
    if (this._clipboardBeforeRestore) {
      const previous = this._clipboardBeforeRestore;
      const clipboard = St.Clipboard.get_default();
      clipboard.set_text(St.ClipboardType.CLIPBOARD, previous.clipboard ?? "");
      clipboard.set_text(St.ClipboardType.PRIMARY, previous.primary ?? "");
      this.clipboardOwned = false;
    }
    this._clipboardBeforeRestore = null;

    this.sqlite?.destroy();
    this.searchItem?.destroy();
    // Disconnects the categories' settings handlers; leaving them connected
    // would fire _onFilterChanged on destroyed items after re-enable.
    this.emojiCategories?.forEach((c) => c.destroy());
    EmojiButton.destroyTooltip();
    this._buttonMenuItem?.destroy();
    // Destroys the menu and all its remaining children (the categories'
    // items); below we only drop our references.
    this.super_btn?.destroy();
    this.searchItem = null;
    this._settings = null;
    this.super_btn = null;
    this.sqlite = null;
    this._buttonMenuItem = null;
    this.emojiCategories = null;
  }

  // Anything the user keeps in $XDG_CONFIG_HOME/emoji-copy/custom.json, in the
  // same shape build/custom.py uses: {emoji: {"description": [...], "group"}}.
  // It lives in memory only and is read again on every enable.
  async _loadCustomEmojis(sqlite) {
    const path = GLib.build_filenamev([
      GLib.get_user_config_dir(),
      "emoji-copy",
      "custom.json",
    ]);

    let contents;
    try {
      const [bytes] = await Gio.File.new_for_path(path).load_contents_async(null);
      contents = new TextDecoder().decode(bytes);
    } catch (error) {
      // Not having a custom.json is the normal case; anything else is worth a line
      if (error.code !== Gio.IOErrorEnum.NOT_FOUND) {
        console.warn(`Cannot read ${path}:`, error);
      }
      return;
    }

    let custom;
    try {
      custom = JSON.parse(contents);
    } catch (error) {
      console.error(`Ignoring ${path}:`, error);
      return;
    }
    if (typeof custom !== "object" || custom === null || Array.isArray(custom)) {
      console.error(`Ignoring ${path}: expected an object of emojis`);
      return;
    }

    for (const [emoji, entry] of Object.entries(custom)) {
      const { description = [], group = null } = entry ?? {};
      if (!Array.isArray(description) || (group !== null && typeof group !== "string")) {
        console.warn(`Skipping ${emoji}: description has to be a list of words, group a string`);
        continue;
      }
      sqlite.insert_emoji(emoji, description.join(" "), group);
    }
  }

  toggleMenu() {
    const windowLocation = this._settings.get_string("window-location");

    if (this.super_btn.menu.isOpen) {
      this.super_btn.menu.close();
      return;
    }

    if (!this._cursorAnchor) {
      this._cursorAnchor = new St.Widget({
        width: 1,
        height: 1,
        opacity: 0,
        reactive: false,
      });
      Main.uiGroup.add_child(this._cursorAnchor);
    }

    if (windowLocation === "cursor") {
      let x, y;
      [x, y] = global.get_pointer();

      const margin = 10;
      const clampedX = Math.max(margin, Math.min(x, global.stage.width - margin));
      const clampedY = Math.max(margin, Math.min(y, global.stage.height - margin));

      this._cursorAnchor.set_position(clampedX, clampedY);
      this.super_btn.menu.sourceActor = this._cursorAnchor;
    } else {
      this.super_btn.menu.sourceActor = this.super_btn;
    }

    this.super_btn.menu.open(true);
  }

  updateStyle() {
    this.searchItem.updateStyleRecents();
    this.emojiCategories.forEach(function (c) {
      c.updateStyle();
    });
  }

  updateNbCols() {
    let nbCols = this._settings.get_int("nbcols");
    this.emojiCategories.forEach(function (c) {
      c.setNbCols(nbCols);
    });

    // Update in place: recreating the EmojiSearchItem would remove the
    // search entry and recents row from the menu without re-adding them.
    this.searchItem.setNbCols(nbCols);
  }

  _onOpenStateChanged(_, open) {
    if (open) {
      // The clipboard still holds whatever was copied before opening the
      // menu; the first "append" selection must not append to it.
      this.clipboardOwned = false;
      this.setPendingClipboard(null);
    } else {
      // Copy what was collected and reorder "recently used", now that the
      // row is no longer visible.
      this.flushPendingClipboard();
      this.searchItem.commitPendingRecents();
    }

    this.super_btn.visible = open || this._settings.get_boolean("always-show");
    this.clearCategories();
    this.searchItem.searchEntry.set_text("");

    // A second open/close before the previous source fires would leak it and
    // leave the stale callback focusing a closed menu.
    if (this.timeoutSourceId) {
      GLib.Source.remove(this.timeoutSourceId);
    }
    this.timeoutSourceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 20, () => {
      if (open) {
        global.stage.set_key_focus(this.searchItem.searchEntry);
      }
      this.timeoutSourceId = null;
      return GLib.SOURCE_REMOVE;
    });
  }

  setPendingClipboard(text) {
    this.pendingClipboard = text;
    this.searchItem?.showPending(text);
  }

  // Copies the text collected with "copy-on-close", once.
  flushPendingClipboard() {
    const text = this.pendingClipboard;
    // null means nothing collected; undefined when enable() never got far
    // enough to initialise the field, and disable() still reaches this.
    if (typeof text !== "string") {
      return;
    }
    this.setPendingClipboard(null);
    const clipboard = St.Clipboard.get_default();
    clipboard.set_text(St.ClipboardType.CLIPBOARD, text);
    clipboard.set_text(St.ClipboardType.PRIMARY, text);
  }

  clearCategories() {
    // The categories are the only items built on top of this menu, so close
    // them directly instead of walking it with the private _getMenuItems().
    for (const category of this.emojiCategories) {
      category.getButton().set_checked(false);
      category.super_item.setSubmenuShown(false);
      category.super_item.visible = false;
    }

    this._onSearchTextChanged();
  }

  _onSearchTextChanged() {
    this.searchItem._onSearchTextChanged();
  }

  _createAllCategories(nbCols) {
    this.emojiCategories = [];

    const CAT_LABELS = [
      _("Smileys & Body"),
      _("Peoples & Clothing"),
      _("Animals & Nature"),
      _("Food & Drink"),
      _("Travel & Places"),
      _("Activities & Sports"),
      _("Objects"),
      _("Symbols"),
      _("Flags"),
    ];

    const CAT_ICONS = [
      "face-smile-symbolic",
      "emoji-people-symbolic",
      "emoji-nature-symbolic",
      "emoji-food-symbolic",
      "emoji-travel-symbolic",
      "emoji-activities-symbolic",
      "emoji-objects-symbolic",
      "emoji-symbols-symbolic",
      "emoji-flags-symbolic",
    ];

    for (let i = 0; i < 9; i++) {
      this.emojiCategories[i] = new EmojiCategory(
        this,
        CAT_LABELS[i],
        CAT_ICONS[i],
        i,
      );
      this.emojiCategories[i].setNbCols(nbCols);
    }
  }

  _addAllCategories() {
    for (let i = 0; i < 9; i++) {
      this.super_btn.menu.addMenuItem(this.emojiCategories[i].super_item);
    }
  }

  _renderPanelMenuHeaderBox() {
    this._buttonMenuItem = new PopupMenu.PopupBaseMenuItem({
      reactive: false,
      can_focus: false,
    });
    for (let i = 0; i < this.emojiCategories.length; i++) {
      this._buttonMenuItem.add_child(this.emojiCategories[i].getButton());
    }
  }

  _bindShortcut() {
    Main.wm.addKeybinding(
      "emoji-keybind",
      this._settings,
      Meta.KeyBindingFlags.NONE,
      Shell.ActionMode.ALL,
      this.toggleMenu.bind(this),
    );
  }

  get_super_btn() {
    return this.super_btn;
  }
}
