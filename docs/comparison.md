# Compare a report with a proposed result in TEST

## Submit a result for review

1. Open the ticket in **Tablero de QA** and check the requested change. Choose **Ver captura** to inspect the original image if the client included one.
2. Move the ticket to **En pruebas** and verify the result. Choose **Solicitar aprobación**. Complete the internal fields and the public summary. The original client will see the summary and the optional result image.
3. In **Después**, attach, paste or capture a single image of the result. Reproduce the original screen size, position and zoom when possible. Use **Ocultar datos** to mask private information, or remove the image. The [screenshot editor limits](follow-up.md) also apply to result images.
4. Choose **Solicitar aprobación**. If you attached an image, inspect the flattened preview, use **Editar propuesta** for any corrections, then choose **Confirmar envío al cliente**. An image-free proposal still uses the existing single submission. Closing the ticket, leaving this status or ending the session discards the unsent image. This action records a proposal in QA. Email delivery depends on the existing notification settings.

## Review the change

From the [portal](client-portal.md), the marker panel, the original report history or an authorized operator's ticket, choose **Comparar antes y después**. **Antes** shows the original client image. **Después** shows the proposed result. Choose **Ambas** to see the two together. Narrow screens stack the images. Use the individual zoom buttons to inspect details. Choose **Ocultar comparación** to remove the previews from the page.

If only the result is available, choose **Ver resultado**. With only an original image, choose **Ver captura**. These images are snapshots supplied by the participants. Check the current page or app as well. Approval and revision requests follow the [round rules](rounds.md) and require a separate explicit decision.

## Access and verification

Images are fetched on demand through the existing authenticated screenshot endpoint. The result request includes the ticket revision. An adjustment or withdrawn proposal invalidates the previous result. Attach a new result for the next proposal. Approved results remain attached for the project's access window. Decision history is separate from image retention. If a proposal changes during review, refresh and inspect the current revision again.

Run `node test/compare-browser.mjs` and `node test/compare-browser.mjs --webkit` from the repository root. The synthetic tests exercise the board, client report and portal at desktop and touch viewport sizes. Check a preview edit, a status change, a single available image, an expired grant and a revision conflict. Verify that no image is sent before confirmation and that the original report remains intact.
