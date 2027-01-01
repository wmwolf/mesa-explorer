# pgstar's reference lines

These files are copied unchanged from MESA 26.04.1,
`$MESA_DIR/data/star_data/plot_info`, where pgstar reads them. MESA is
distributed under the GNU Lesser General Public License, version 3.

Each line is a point, `log10(density) log10(temperature)`:

| File | Line |
|---|---|
| `hydrogen_burn.data`, `helium_burn.data`, `carbon_burn.data`, `oxygen_burn.data` | where each burning stage becomes important |
| `psi4.data` | electron degeneracy, where the Fermi energy is about 4kT |
| `gamma_4_thirds.data` | where the adiabatic exponent Γ₁ falls below 4/3 |

The browser puts them where a script expects to find MESA (`MESA_DIR=/mesa`),
so downloaded scripts read the same files from a local MESA installation.
