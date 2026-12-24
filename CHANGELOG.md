# Changes

## 0.1.1, early preview, the first ready-made download

- Starter sounds and songs. The first time TalkMix starts it adds 8 sounds to the pads and 3 songs to Music, so a new deck is not empty. A deck that already exists is not changed.
- They are made by code in the new `starter` folder when they are needed. No sound files, no samples and no recordings come with TalkMix for them. The first start takes a moment longer because of this.
- "Add the starter sounds" under "Devices & setup" brings back the ones you removed. It never adds one twice. A starter sound that lost its file gets its sound back. The same button is offered where the pads or the music list are empty.
- Only TalkMix's own page and programs on this PC can ask for them. A browser add-on, a web page and the phone remote cannot.
- A new test, `test\starter-test.js`. `npm test` runs it too. The other tests start TalkMix with the starter set switched off (`TALKMIX_NO_STARTER=1`), so they check what they checked before.
- Not done yet: nobody has listened to the starter sounds. They were checked by numbers only.
- A ready-made download can now be made: one zip with the whole source, the two built programs and a copy of Node.js. You unpack it and double-click `TalkMix.exe`. Node.js does not have to be installed for it. VB-CABLE is not in the zip and is still needed.
- `helper\pack.js` makes that zip. It refuses when a built program is missing or older than its source, when Node's licence text is not given, or when it finds details of your PC in the files.
- `TalkMix.exe` now uses the Node.js in the folder `node` next to it when there is one, and the installed Node.js otherwise.
- The messages of `TalkMix.exe` say in plain words what to do. There is a new one for the most common mistake: TalkMix was started from inside the zip, or its folder is not complete.
- `START HERE.txt`, a guide for someone who has never seen TalkMix. It is at the top of the ready-made download. It names every Windows question at the step where it shows up, and says how to put Discord back as it was.
- `helper\pack.js` prints every file it packed, so that a file that does not belong is seen before the zip is sent. It leaves out an earlier download that was unpacked in the source folder, a `.git` file, `.env` files and a `.claude` folder. It refuses an `--out` folder that is a folder of the source with other files in it, and a `node.exe` that is not signed by the OpenJS Foundation. A zip and a folder from an earlier run are replaced only when the new ones are complete.
- "Devices & setup" now says where VB-CABLE comes from, for a PC that does not have it yet.
- The README and `START HERE.txt` give one address for VB-CABLE, recommend "Default" as the input device in Discord, and say that the Discord settings stay changed until you change them back.
- Tried on a second PC: the zip was unpacked and `TalkMix.exe` was started there, hidden, with no Node.js to be found except the one in the zip. It used that one, and the starter sounds were there. Without the folder `node` it used the installed Node.js. Not tried there: the window, the virtual cable, a call, and the Windows warning on a downloaded copy.
- Not done yet: the VB-CABLE page, its installer and Discord were not looked at again for `START HERE.txt`. Removing VB-CABLE was not tried.

## 0.1.0, early preview

First public version of the source. No installer and no ready-built download.

What is in it:

- Sound pads, a music player and the sound of one program, mixed with your voice and sent into a virtual audio cable, with separate "They hear" and "You hear" levels.
- System-wide hotkeys for pads and for "Stop all".
- The virtual cable is made the Windows default microphone while TalkMix is open, and the old microphone is put back when it closes.
- A Firefox add-on to switch Firefox sound on and off, choose which tabs are heard, and play pads.
- A phone remote on the home Wi-Fi, paired with a code or a square code.
- Commands for button tools through a web request on this PC.
- Tests. Most of them run with hidden browsers and a throwaway data folder; the README says which ones use your real devices.

The Firefox add-on has its own version number (1.0.0).

Built and tried on one PC only. See "State of the project" in the README.
