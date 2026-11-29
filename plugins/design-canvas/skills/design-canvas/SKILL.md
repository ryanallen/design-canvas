---
name: design-canvas
description: Create a shareable visual board from one to eight static HTML page designs, or read and revise an existing public Design Canvas. Use when the user wants to compare or present HTML options and open the result in a browser.
---

# Design Canvas

Use `create_canvas` to make a public visual board from HTML page options. Give each option a short name and complete HTML for its content and styles. Return the link the tool gives you. The user can open it in a browser, edit and comment on their copy, then choose **Share a copy online** for a new link.

Use `read_canvas` when the user gives a Design Canvas link and asks you to review or revise it. The ID is the last part of the `/c/<id>` address. Use `revise_canvas` after reading it, and provide every page in the new version. Revision creates a new link; the old link still works.

Public links can be opened by anyone who has them and expire after one year. Scripts, embeds, and form actions are removed from shared pages. Do not send private HTML or sensitive data to the public canvas service. For private prototypes or scripts that must run, direct the user to the local Design Canvas at https://ryanallen.com/design-canvas/install/.
